// ============================================================
// NAIP impervious change - v6.4 (final map 'v3b' = asset ..._v3) - west Chatham corridor
// 3 classes per year: 0 vegetation/water, 1 impervious, 2 bare/cleared.
//
// Drawn imports needed (set each one's type to FeatureCollection with the gear icon):
//   studyArea  (polygon)
//   impervious (points)  - impervious in BOTH years        -> class 1
//   pervious   (points)  - vegetation/water in BOTH years  -> class 0
//   bare13     (points)  - bare/cleared ground in 2013     -> class 2 (2013 model only)
//   bare23     (points)  - bare/cleared ground in 2023     -> class 2 (2023 model only)
//   stable     (polygons) - areas you know did not change
//   exclude    (polygons) - disposal area, mine pit
// Class values are set by the script, so the 'class' property on the imports
// doesn't matter.
//
// RUN ORDER:
//   1. 'CHECK'  - counts, out-of-bag error, cross-validation, too-close check.
//   2. 'EXPORT' - change map to Asset (v3). Wait for it to finish.
//   3. 'VIEW'   - browse v3 (fast).
//   4. 'EVAL'   - two Tasks: eval_v3_west (map values at the 325 labeled points)
//                 and stats_v3_west (v3 areas). Then run accuracy_v3.py.
//   'LABEL'     - 2013/2023 side-by-side viewer (jump to any accuracy point id).
//   5. 'OVERLAY' - Console shows a quick data check; Tasks tab: overlay_v3b_west.
//   6. 'NLCD'    - Console only.
//   7. 'RUNOFF'  - set P_IN first. Console: curve number check; Tasks tab: runoff_basins_v3b_west.
//   8. 'PONDS'   - POND_STEP 'PREVIEW': tune POND_NDWI on a few known ponds (small box, fast).
//                  POND_STEP 'EXPORT': Tasks tab -> new_ponds_west_v1 (asset). Wait for it.
//                  POND_STEP 'TABLES': Tasks tab -> ponds_basins_v3_west (CSV) and new_ponds_v3_west (SHP).
// ============================================================

// ---------- SETTINGS ----------
var MODE = 'VIEW';          // 'CHECK' | 'EXPORT' | 'VIEW' | 'EVAL' | 'LABEL' | 'OVERLAY' | 'NLCD' | 'RUNOFF' | 'PONDS'
var SHOW_DIAGNOSTICS = true; // CHECK mode: cross-validation + error layers (slow)
var USE_RB = true;           // add the RB warmth band to both models

var YEAR_OLD = 2013;
var YEAR_NEW = 2023;
var SHADOW_MAX = 60;         // mean R,G,B below this = shadow (either year)
var MIN_PATCH = 50;          // drop new patches smaller than this (m2)
var TEX_RADIUS = 2;          // texture window = (2*2+1) = 5 x 5 m
var MIN_DIST_TO_ACC = 30;    // training points must be farther than this from accuracy points (m)
var CRS = 'EPSG:26917';

var ASSET_ROOT   = 'projects/cearhub/assets';
var CHANGE_ASSET = ASSET_ROOT + '/naip_change_west_2013_2023_v3';  // FINAL map ('v3b' in notes/results; there is no _v3b asset)
var SAMPLE_ASSET = ASSET_ROOT + '/accuracy_points_west';   // existing labeled sample
var NWI_ASSET    = ASSET_ROOT + '/nwi_chatham';
var NWI_FIELD    = 'ATTRIBUTE';

// Overlay layers. Leave a path as '' to skip that overlay until it's uploaded.
var SOIL_ASSET   = ASSET_ROOT + '/ssurgo_hsg_west';
var SOIL_FIELD   = 'hydgrpdcd';
var FLOOD_ASSET  = ASSET_ROOT + '/fema_fldhaz_west';
var PLACES_ASSET = '';   // e.g. ASSET_ROOT + '/ga_places' (Census TIGER/Line places)
var PLACE_FIELD  = 'NAME';
var PLACE_NAMES  = ['Pooler', 'Port Wentworth', 'Garden City', 'Bloomingdale', 'Savannah'];
var NLCD_IMP     = 'projects/sat-io/open-datasets/USGS/ANNUAL_NLCD/FRACTIONAL_IMPERVIOUS_SURFACE';
var BASIN_SUB_ASSET = 'projects/cearhub/assets/basins_canal_west_sub';   // level 2 (main analysis)
var BASIN_ASSET     = 'projects/cearhub/assets/basins_canal_west';       // level 1 (summary / robustness)

// Runoff (MODE 'RUNOFF'). SCS / TR-55 curve numbers by hydrologic soil group.
var P_IN = 8.09;   // 25-yr, 24-hr rainfall depth in inches from NOAA Atlas 14 PFDS (Pooler). FILL IN.
var CN_VEG  = {A: 30, B: 55, C: 70, D: 77};   // "woods, good condition" = pre-development cover
var CN_BARE = {A: 77, B: 86, C: 91, D: 94};   // "newly graded areas (pervious, no vegetation)"
var CN_IMP  = 98;                             // paved / roofs

// New ponds (MODE 'PONDS'). Water = classified veg/water (class 0) AND NDWI above POND_NDWI.
var POND_NDWI   = 0.15;    // NDWI = (G - N) / (G + N); raise if wet fields/shade show up as water
var POND_MIN_M2 = 500;   // smallest new pond kept (~0.25 ac). Earth Engine limit: 1024 or less.
var POND_REQUIRE_CLASS0 = true;  // water must also be classified veg/water (class 0); set false if
                                 // murky/green ponds are classed impervious or bare
var POND_OPEN_PX = 2;     // removes strips narrower than ~5 m (shoreline shifts between years)
var POND_STEP = 'TABLES'; // 'PREVIEW' (small box, fast, for tuning POND_NDWI) | 'EXPORT' (pond map -> asset)
                           // | 'TABLES' (from the asset: per-basin CSV + pond outlines + fast map layers)
var POND_PREVIEW_LONLAT = [-81.304934, 32.090589];   // center of the preview box; get new ones from the Inspector
var POND_PREVIEW_M = 600;  // preview box size (m)
var POND_ASSET = ASSET_ROOT + '/new_ponds_west_v1';  // bump the suffix if you re-export with new settings

var USE_TIDAL_MASK = true;
var MASK_TIDAL_FRESHWATER = true;

// Class colors: 0 vegetation/water, 1 impervious, 2 bare
var CLASS_VIS = {min: 0, max: 2, palette: ['33aa33', '404040', 'e0c080']};

// ---------- STUDY AREA AND IMAGERY ----------
var chatham = ee.FeatureCollection('TIGER/2018/Counties')
  .filter(ee.Filter.and(ee.Filter.eq('STATEFP', '13'),
                        ee.Filter.eq('NAME', 'Chatham')));
var region = ee.Geometry(ee.FeatureCollection(studyArea).geometry()
  .intersection(chatham.geometry(), ee.ErrorMargin(1))
  .difference(ee.FeatureCollection(exclude).geometry(), ee.ErrorMargin(1))
  .getInfo());

var naip = ee.ImageCollection('USDA/NAIP/DOQQ').filterBounds(region);
var rgb = {bands: ['R', 'G', 'B'], min: 0, max: 255};

function tilesFor(year) {
  return naip.filter(ee.Filter.calendarRange(year, year, 'year'));
}
function clipIfExport(img) {
  return MODE === 'EXPORT' ? img.clip(region) : img;
}

// Draws a FeatureCollection as a static layer (fast to pan/zoom).
function addStatic(fc, vis, name, shown) {
  fc.map(function (f) {
    return f.setGeometry(f.geometry().transform('EPSG:4326', 0.1));
  }).evaluate(function (geo, err) {
    if (err) { print('Layer "' + name + '" failed:', err); return; }
    var feats = geo.features.map(function (f) {
      return ee.Feature(ee.Geometry(f.geometry), f.properties);
    });
    Map.addLayer(ee.FeatureCollection(feats), vis, name, shown);
  });
}

// "0 = 79, 1 = 115, 2 = 5" style text from a property histogram.
function countsText(fc, prop) {
  var h = ee.Dictionary(fc.aggregate_histogram(prop));
  var parts = h.keys().map(function (k) {
    return ee.String(k).cat(' = ').cat(ee.Number(h.get(k)).int().format());
  });
  return ee.Algorithms.If(h.size().eq(0), 'none', ee.List(parts).join(', '));
}

// Bands: R, G, B, N, NDVI, NDWI, TEX (+ RB if USE_RB).
// TEX = standard deviation of brightness in a 5 x 5 m window, computed on a fixed
// 1 m grid so the window is the same size in both years (2013 and 2023 NAIP have
// different native pixel sizes). Because of that fixed grid, live map layers that
// use the classifier only work zoomed in (~16+).
function prep(year) {
  var img = clipIfExport(tilesFor(year).mosaic());
  var ndvi = img.normalizedDifference(['N', 'R']).rename('NDVI');
  var ndwi = img.normalizedDifference(['G', 'N']).rename('NDWI');
  var bright = img.select(['R', 'G', 'B']).reduce(ee.Reducer.mean())
    .reproject({crs: CRS, scale: 1});
  var tex = bright.reduceNeighborhood({
    reducer: ee.Reducer.stdDev(),
    kernel: ee.Kernel.square(TEX_RADIUS, 'pixels')
  }).rename('TEX');
  var out = img.select(['R', 'G', 'B', 'N']).addBands(ndvi).addBands(ndwi).addBands(tex);
  if (USE_RB) out = out.addBands(img.normalizedDifference(['R', 'B']).rename('RB'));
  return out;
}

// ---------- TRAINING DATA ----------
// 'src' records which drawn import a point came from (shows in the Inspector).
function asClass(fc, c, src) {
  return ee.FeatureCollection(fc).map(function (f) {
    return f.set({'class': c, 'src': src});
  });
}
var impPts    = asClass(impervious, 1, 'impervious');
var pervPts   = asClass(pervious, 0, 'pervious');
var bare13Pts = asClass(bare13, 2, 'bare13');
var bare23Pts = asClass(bare23, 2, 'bare23');
// Each year's model gets the both-years points plus that year's bare points.
var training13 = impPts.merge(pervPts).merge(bare13Pts).filterBounds(region);
var training23 = impPts.merge(pervPts).merge(bare23Pts).filterBounds(region);

function trainRF(img, coll) {
  var samples = img.sampleRegions({
    collection: coll, properties: ['class'], scale: 1, projection: CRS
  });
  var rf = ee.Classifier.smileRandomForest(100)
    .train(samples, 'class', img.bandNames());
  return {samples: samples, rf: rf};
}

function cleanPatches(mask) {
  var m = mask.reproject({crs: CRS, scale: 1}).selfMask();
  return m.updateMask(m.connectedPixelCount(MIN_PATCH, true).gte(MIN_PATCH));
}

function buildChange() {
  var imgOld = prep(YEAR_OLD);
  var imgNew = prep(YEAR_NEW);
  var tOld = trainRF(imgOld, training13);
  var tNew = trainRF(imgNew, training23);

  var c13 = imgOld.classify(tOld.rf).rename('cls2013');
  var c23 = imgNew.classify(tNew.rf).rename('cls2023');

  function brightness(img) {
    return img.select(['R', 'G', 'B']).reduce(ee.Reducer.mean());
  }
  var shadow = brightness(imgOld).lt(SHADOW_MAX)
    .or(brightness(imgNew).lt(SHADOW_MAX)).rename('shadow');

  // New impervious: impervious in 2023, NOT impervious in 2013 (2013 may be
  // vegetation OR bare - bare in 2013 then paved by 2023 counts as new).
  var newImp = cleanPatches(c23.eq(1).and(c13.neq(1)).and(shadow.not()));
  // New bare/cleared: bare in 2023, vegetation/water in 2013.
  var newBare = cleanPatches(c23.eq(2).and(c13.eq(0)).and(shadow.not()));

  var dataMask = imgOld.select('R').mask().and(imgNew.select('R').mask());

  var out = clipIfExport(ee.Image.cat([
    c13.eq(1).rename('imp2013'),
    c23.eq(1).rename('imp2023'),
    shadow,
    newImp.unmask(0).rename('new'),
    newBare.unmask(0).rename('newBare'),
    c13, c23
  ]).toByte().updateMask(dataMask));

  return {out: out, imgOld: imgOld, imgNew: imgNew, tOld: tOld, tNew: tNew};
}

// Tidal mask (corrected regex for mixed classes like PFO1/4R, PSS1/2T).
function tidalKeep() {
  if (!USE_TIDAL_MASK) return {keep: ee.Image(1), tidal: null};
  var nwi = ee.FeatureCollection(NWI_ASSET).filterBounds(region);
  var flagged = nwi.map(function (f) {
    var a = ee.String(ee.Algorithms.If(f.get(NWI_FIELD), f.get(NWI_FIELD), ''));
    var estMar = a.match('^(E|M|R1)').length().gt(0);
    var tidalFresh = a.match('^P[A-Z]{2}[0-9]*(/([A-Z]{2}[0-9]*|[0-9]+))?[RSTV]')
      .length().gt(0);
    var flag = MASK_TIDAL_FRESHWATER ? estMar.or(tidalFresh) : estMar;
    return f.set('tidal', flag);
  });
  var tidal = flagged.filter(ee.Filter.eq('tidal', 1));
  var tidalImg = ee.Image(0).byte().paint(tidal, 1);
  return {keep: tidalImg.eq(0), tidal: tidal};
}

// ============================================================
// MODE: CHECK
// ============================================================
if (MODE === 'CHECK') {
  var b = buildChange();

  print('Bands used:', b.imgOld.bandNames());
  print('Study area (km2):', region.area(1).divide(1e6));
  print('2013 training points (0 veg/water, 1 impervious, 2 bare):', countsText(training13, 'class'));
  print('2023 training points (0 veg/water, 1 impervious, 2 bare):', countsText(training23, 'class'));
  print('Out-of-bag error ' + YEAR_OLD + ':', b.tOld.rf.explain().get('outOfBagErrorEstimate'));
  print('Out-of-bag error ' + YEAR_NEW + ':', b.tNew.rf.explain().get('outOfBagErrorEstimate'));

  // Training points too close to the accuracy sample (should be none).
  var accPts = ee.FeatureCollection(SAMPLE_ASSET);
  var allTrain = impPts.merge(pervPts).merge(bare13Pts).merge(bare23Pts);
  var tooClose = ee.Join.simple().apply(allTrain, accPts,
    ee.Filter.withinDistance({distance: MIN_DIST_TO_ACC, leftField: '.geo',
                              rightField: '.geo', maxError: 1}));
  print('Training points within ' + MIN_DIST_TO_ACC + ' m of an accuracy point, by import (want none):',
        countsText(tooClose, 'src'));

  Map.centerObject(region, 12);
  Map.addLayer(tilesFor(YEAR_OLD).mosaic(), rgb, 'VIEW ' + YEAR_OLD, false);
  Map.addLayer(tilesFor(YEAR_NEW).mosaic(), rgb, 'VIEW ' + YEAR_NEW, true);
  Map.addLayer(ee.Image().paint(region, 0, 4), {palette: ['red']}, 'Study area');
  // Slow, live classifier layers. Zoom to ~16+ before turning on.
  Map.addLayer(b.out.select('cls2023'), CLASS_VIS, 'Classes ' + YEAR_NEW + ' (slow)', false);
  Map.addLayer(b.out.select('cls2013'), CLASS_VIS, 'Classes ' + YEAR_OLD + ' (slow)', false);
  Map.addLayer(b.out.select('new').selfMask(), {palette: ['ff0000']}, 'New impervious (slow)', false);
  Map.addLayer(b.out.select('newBare').selfMask(), {palette: ['ff9900']}, 'New bare (slow)', false);
  addStatic(tooClose.select(['src']), {color: '00ffff'},
            'Training too close to accuracy points (cyan)', true);

  if (SHOW_DIAGNOSTICS) {
    var cv13 = crossValidate(b.imgOld, training13, String(YEAR_OLD));
    var cv23 = crossValidate(b.imgNew, training23, String(YEAR_NEW));

    // 2013 bare called impervious -> those sites look "impervious both years",
    // so if they get paved by 2023 they are MISSED (hurts recall).
    addStatic(cv13.filter(ee.Filter.and(ee.Filter.eq('class', 2), ee.Filter.eq('pred', 1)))
                .select(['src', 'class', 'pred']),
              {color: 'ffffff'}, '2013 bare called impervious (white)', true);
    // 2023 veg/bare called impervious -> FALSE RED (hurts precision).
    addStatic(cv23.filter(ee.Filter.and(ee.Filter.neq('class', 1), ee.Filter.eq('pred', 1)))
                .select(['src', 'class', 'pred']),
              {color: 'ff8800'}, '2023 veg/bare called impervious (orange)', true);
    // All other mistakes, off by default.
    addStatic(wrongOnly(cv13).select(['src', 'class', 'pred']),
              {color: 'ffff00'}, 'All 2013 mistakes (yellow)', false);
    addStatic(wrongOnly(cv23).select(['src', 'class', 'pred']),
              {color: 'ff00ff'}, 'All 2023 mistakes (magenta)', false);
  }
}

// ============================================================
// MODE: VIEW
// ============================================================
if (MODE === 'VIEW') {
  // Kept light on purpose: the photo layers start OFF (zoom to ~15 before turning
  // them on), and the outline uses the simple drawn studyArea polygon instead of
  // the detailed county-clipped region.
  var cv_ = ee.Image(CHANGE_ASSET);
  Map.centerObject(ee.FeatureCollection(studyArea), 12);
  Map.addLayer(tilesFor(YEAR_OLD).mosaic(), rgb, 'VIEW ' + YEAR_OLD + ' (zoom in first)', false);
  Map.addLayer(tilesFor(YEAR_NEW).mosaic(), rgb, 'VIEW ' + YEAR_NEW + ' (zoom in first)', false);
  Map.addLayer(ee.FeatureCollection(studyArea).style({color: 'red', fillColor: '00000000', width: 4}),
               {}, 'Study area');
  Map.addLayer(cv_.select('cls2023'), CLASS_VIS, 'Classes ' + YEAR_NEW, false);
  Map.addLayer(cv_.select('cls2013'), CLASS_VIS, 'Classes ' + YEAR_OLD, false);
  Map.addLayer(cv_.select('shadow').selfMask(), {palette: ['aa00ff']}, 'Shadow mask (purple)', false);
  Map.addLayer(cv_.select('newBare').selfMask(), {palette: ['ff9900']}, 'New bare/cleared (orange)', false);
  Map.addLayer(cv_.select('new').selfMask(), {palette: ['ff0000']}, 'New impervious (red)', true);

  var hot = ee.FeatureCollection(BASIN_SUB_ASSET).filter(ee.Filter.inList('sub_id', [15, 18]));
  Map.addLayer(hot.style({color: '00ffff', fillColor: '00000000', width: 3}), {}, 'Trib 5 (id 15) and Trib 4 (id 18)');
  Map.addLayer(hot, {color: '00ffff'}, 'click me (Inspector shows sub_id)', false);
  Map.centerObject(hot, 13);
}

// ============================================================
// MODE: EXPORT
// Bands: imp2013, imp2023, shadow, new, newBare, cls2013, cls2023
// ============================================================
if (MODE === 'EXPORT') {
  var bx = buildChange();
  Export.image.toAsset({
    image: bx.out,
    description: 'naip_change_west_2013_2023_v3',
    assetId: CHANGE_ASSET,
    region: region,
    crs: CRS,
    scale: 1,
    maxPixels: 1e11,
    pyramidingPolicy: {'.default': 'mode'}
  });
  print('Tasks tab: RUN naip_change_west_2013_2023_v3.');
}

// ============================================================
// MODE: EVAL - score v3 against the existing labeled points
// ============================================================
if (MODE === 'EVAL') {
  var ch = ee.Image(CHANGE_ASSET);
  var ap = ee.FeatureCollection(SAMPLE_ASSET);

  var vals = ch.select(['new', 'newBare', 'cls2013', 'cls2023']).sampleRegions({
    collection: ap, properties: ['id'], scale: 1, projection: CRS
  });
  Export.table.toDrive({
    collection: vals, description: 'eval_v3_west', fileFormat: 'CSV',
    selectors: ['id', 'new', 'newBare', 'cls2013', 'cls2023']
  });

  var keep = tidalKeep().keep;
  var ok = ch.select('shadow').eq(0).and(keep);
  var sums = ee.Image.cat([
    ch.select('new').eq(1).and(ok).rename('new_m2'),
    ch.select('newBare').eq(1).and(ok).rename('newbare_m2')
  ]).reduceRegion({
    reducer: ee.Reducer.sum(), geometry: region,
    crs: CRS, scale: 1, maxPixels: 1e11, tileScale: 4
  });
  var stableGeom = ee.FeatureCollection(stable).filterBounds(region).geometry();
  var stableFalse = ch.select('new').reduceRegion({
    reducer: ee.Reducer.mean(), geometry: stableGeom,
    crs: CRS, scale: 1, maxPixels: 1e10
  }).get('new');
  Export.table.toDrive({
    collection: ee.FeatureCollection([ee.Feature(null, sums)
      .set('stable_false_new_share', stableFalse)]),
    description: 'stats_v3_west', fileFormat: 'CSV',
    selectors: ['new_m2', 'newbare_m2', 'stable_false_new_share']
  });

  print('Tasks tab: run eval_v3_west and stats_v3_west.');
  Map.centerObject(region, 12);
  Map.addLayer(ch.select('new').selfMask(), {palette: ['ff0000']}, 'New impervious v3', false);
}

// ============================================================
// MODE: LABEL - 2013 / 2023 viewer for the accuracy points
// ============================================================
if (MODE === 'LABEL') {
  var apL = ee.FeatureCollection(SAMPLE_ASSET);
  var viewOld = tilesFor(YEAR_OLD).mosaic();
  var viewNew = tilesFor(YEAR_NEW).mosaic();

  var leftMap = ui.Map();
  var rightMap = ui.Map();
  leftMap.addLayer(viewOld, rgb, String(YEAR_OLD));
  rightMap.addLayer(viewNew, rgb, String(YEAR_NEW));
  leftMap.add(ui.Label(String(YEAR_OLD), {position: 'bottom-left', fontWeight: 'bold'}));
  rightMap.add(ui.Label(String(YEAR_NEW), {position: 'bottom-right', fontWeight: 'bold'}));
  ui.Map.Linker([leftMap, rightMap]);
  ui.root.widgets().reset([ui.SplitPanel({
    firstPanel: leftMap, secondPanel: rightMap, orientation: 'horizontal', wipe: false
  })]);

  var idx = 0;
  var total = null;
  var info = ui.Label('Loading points...');

  function setRing(map, layer) {
    if (map.layers().length() > 1) map.layers().set(1, layer);
    else map.layers().add(layer);
  }
  function show() {
    var f = ee.Feature(apL.filter(ee.Filter.eq('id', idx)).first());
    var ring = ee.Image().byte().paint(
      ee.FeatureCollection([ee.Feature(f.geometry().buffer(2.5))]), 1, 2);
    setRing(leftMap, ui.Map.Layer(ring, {palette: ['ffff00']}, 'point'));
    setRing(rightMap, ui.Map.Layer(ring, {palette: ['ffff00']}, 'point'));
    leftMap.centerObject(f.geometry(), 20);
    f.toDictionary(['lon', 'lat']).evaluate(function (d) {
      info.setValue('Point id ' + idx + ' of ' + (total - 1) +
                    '  (' + d.lat.toFixed(6) + ', ' + d.lon.toFixed(6) + ')');
    });
  }
  var prevBtn = ui.Button('< Prev', function () { if (idx > 0) { idx--; show(); } });
  var nextBtn = ui.Button('Next >', function () {
    if (total === null || idx < total - 1) { idx++; show(); }
  });
  var jump = ui.Textbox({placeholder: 'jump to id', onChange: function (v) {
    var n = parseInt(v, 10);
    if (!isNaN(n) && n >= 0 && (total === null || n < total)) { idx = n; show(); }
  }});
  leftMap.add(ui.Panel(
    [info, ui.Panel([prevBtn, nextBtn], ui.Panel.Layout.flow('horizontal')), jump],
    null, {position: 'top-left', width: '260px'}));
  apL.size().evaluate(function (n) { total = n; show(); });
}

// ============================================================
// MODE: OVERLAY - where did the new impervious / bare ground land?
// Every overlay is summarized over the same area as the accuracy work:
// study region, excluding tidal wetlands (NWI) and shadow.
// Columns (acres, from the map's pixels, NOT error-adjusted):
//   new_imp_ac   new constructed impervious (red)
//   new_bare_ac  new bare/cleared ground (orange)
//   combined_ac  red + orange
//   land_ac      all land in that category (for comparison: if 20% of the
//                land is A/B soil but 35% of new impervious is, growth is
//                concentrated there)
// ============================================================
if (MODE === 'OVERLAY') {
  var AC = 4046.8564224;
  var chO = ee.Image(CHANGE_ASSET);
  var okO = chO.select('shadow').eq(0).and(tidalKeep().keep);
  var pa = ee.Image.pixelArea().updateMask(chO.select('new').mask()).updateMask(okO);
  var newImp = chO.select('new');
  var newBareO = chO.select('newBare');
  var areas = ee.Image.cat([
    pa.multiply(newImp).rename('a_new'),
    pa.multiply(newBareO).rename('a_bare'),
    pa.multiply(newImp.or(newBareO)).rename('a_comb'),
    pa.rename('a_land')
  ]);

  // Sum the four area bands for each category code in catImg.
  function summarize(catImg, overlayName, names) {
    var res = areas.addBands(catImg.toInt().rename('cat')).reduceRegion({
      reducer: ee.Reducer.sum().repeat(4).group({groupField: 4, groupName: 'cat'}),
      geometry: region, crs: CRS, scale: 1, maxPixels: 1e12, tileScale: 8
    });
    return ee.FeatureCollection(ee.List(res.get('groups')).map(function (g) {
      g = ee.Dictionary(g);
      var s = ee.List(g.get('sum'));
      var code = ee.Number(g.get('cat')).int();
      return ee.Feature(null, {
        overlay: overlayName,
        code: code,
        category: ee.Dictionary(names).get(code.format(), 'unknown'),
        new_imp_ac: ee.Number(s.get(0)).divide(AC),
        new_bare_ac: ee.Number(s.get(1)).divide(AC),
        combined_ac: ee.Number(s.get(2)).divide(AC),
        land_ac: ee.Number(s.get(3)).divide(AC)
      });
    }));
  }
  function str(f, field) {
    return ee.String(ee.Algorithms.If(f.get(field), f.get(field), ''));
  }

  var tables = [];

  // 1. Freshwater wetlands (NWI). Tidal wetlands are already masked out.
  var nwiC = ee.FeatureCollection(NWI_ASSET).filterBounds(region).map(function (f) {
    var a = str(f, NWI_FIELD);
    var veg = a.match('^P(FO|SS|EM)').length().gt(0);              // forested/shrub/emergent
    var other = a.match('^(P(UB|AB|US|ML)|L|R[2-5])').length().gt(0); // ponds, lakes, streams
    return f.set('code', ee.Algorithms.If(veg, 1, ee.Algorithms.If(other, 2, 0)));
  });
  var nwiImg = ee.Image(0)
    .paint(nwiC.filter(ee.Filter.eq('code', 2)), 2)
    .paint(nwiC.filter(ee.Filter.eq('code', 1)), 1);
  tables.push(summarize(nwiImg, 'wetland_nwi', {
    '0': 'not NWI wetland/water',
    '1': 'freshwater vegetated wetland (PFO/PSS/PEM)',
    '2': 'other freshwater NWI (ponds, lakes, streams)'
  }));
  print('NWI features by overlay code (0 none, 1 vegetated, 2 ponds/lakes/streams):',
        nwiC.aggregate_histogram('code'));

  // 2. Hydrologic soil groups (SSURGO dominant condition).
  if (SOIL_ASSET) {
    var HSG = {'A': 1, 'B': 2, 'C': 3, 'D': 4, 'A/D': 5, 'B/D': 6, 'C/D': 7};
    var soils = ee.FeatureCollection(SOIL_ASSET).filterBounds(region).map(function (f) {
      return f.set('code', ee.Dictionary(HSG).get(str(f, SOIL_FIELD).trim(), 0));
    });
    tables.push(summarize(ee.Image(0).paint(soils, 'code'), 'soil_hsg', {
      '0': 'no group (water, pits, etc.)', '1': 'A', '2': 'B', '3': 'C', '4': 'D',
      '5': 'A/D', '6': 'B/D', '7': 'C/D'
    }));
    print('Soil polygons in study area:', soils.size());
    print('Soil group values found (anything not A-D or A/D, B/D, C/D becomes "no group"):',
          soils.aggregate_histogram(SOIL_FIELD));
  }

  // 3. FEMA flood zones (NFHL S_FLD_HAZ_AR).
  if (FLOOD_ASSET) {
    var flood = ee.FeatureCollection(FLOOD_ASSET).filterBounds(region).map(function (f) {
      var sfha = str(f, 'SFHA_TF').equals('T');                       // 1%-annual-chance zone
      var x02 = str(f, 'ZONE_SUBTY').index('0.2 PCT').gte(0);         // 0.2%-annual-chance zone
      return f.set('code', ee.Algorithms.If(sfha, 1, ee.Algorithms.If(x02, 2, 0)));
    });
    var floodImg = ee.Image(0)
      .paint(flood.filter(ee.Filter.eq('code', 2)), 2)
      .paint(flood.filter(ee.Filter.eq('code', 1)), 1);
    tables.push(summarize(floodImg, 'flood_fema', {
      '0': 'outside mapped flood hazard (zone X unshaded, etc.)',
      '1': '1% annual chance / 100-yr (SFHA: A, AE, AO, VE...)',
      '2': '0.2% annual chance / 500-yr (shaded X)'
    }));
    print('Flood zone values found (FLD_ZONE):', flood.aggregate_histogram('FLD_ZONE'));
  }

  // 4. Cities (optional).
  if (PLACES_ASSET) {
    var places = ee.FeatureCollection(PLACES_ASSET)
      .filter(ee.Filter.inList(PLACE_FIELD, PLACE_NAMES))
      .map(function (f) {
        return f.set('code', ee.List(PLACE_NAMES).indexOf(f.get(PLACE_FIELD)).add(1));
      });
    var placeNames = {'0': 'unincorporated / other'};
    PLACE_NAMES.forEach(function (n, i) { placeNames[String(i + 1)] = n; });
    tables.push(summarize(ee.Image(0).paint(places, 'code'), 'place', placeNames));
    print('Places matched:', places.aggregate_array(PLACE_FIELD));
  }
  
  // 5. Drainage basins (NHDPlus HR catchments grouped by group_basins.py).
  //    Code = sub_id / grp_id from the shapefile; 0 = outside every basin.
  function basinNames(fc, idField) {
    var ids = fc.aggregate_array(idField).map(function (i) { return ee.Number(i).int().format(); });
    return ee.Dictionary.fromLists(ids, fc.aggregate_array('name')).set('0', 'outside all basins');
  }
  var basinTables = [];
  if (BASIN_SUB_ASSET) {
    var subsB = ee.FeatureCollection(BASIN_SUB_ASSET);
    basinTables.push(summarize(ee.Image(0).paint(subsB, 'sub_id'), 'basin_sub',
                               basinNames(subsB, 'sub_id')));
    print('Sub-basins loaded:', subsB.size());
    Map.addLayer(subsB.style({color: 'ffff00', fillColor: '00000000', width: 1}), {}, 'Sub-basins (level 2)', false);
  }
  if (BASIN_ASSET) {
    var basB = ee.FeatureCollection(BASIN_ASSET);
    basinTables.push(summarize(ee.Image(0).paint(basB, 'grp_id'), 'basin_l1',
                               basinNames(basB, 'grp_id')));
    print('Basins loaded:', basB.size());
  }
  if (basinTables.length) {
    Export.table.toDrive({
      collection: ee.FeatureCollection(basinTables).flatten(),
      description: 'overlay_basins_v3b_west', fileFormat: 'CSV',
      selectors: ['overlay', 'code', 'category', 'new_imp_ac', 'new_bare_ac', 'combined_ac', 'land_ac']
    });
    print('Tasks tab: RUN overlay_basins_v3b_west for the basin table only.');
  }

  Export.table.toDrive({
    collection: ee.FeatureCollection(tables).flatten(),
    description: 'overlay_v3b_west', fileFormat: 'CSV',
    selectors: ['overlay', 'code', 'category', 'new_imp_ac', 'new_bare_ac', 'combined_ac', 'land_ac']
  });
  print('Tasks tab: RUN overlay_v3b_west (can take a while - it sums 1 m pixels).');

  Map.centerObject(region, 12);
  Map.addLayer(nwiImg.selfMask(), {min: 1, max: 2, palette: ['00aa88', '3366ff']},
               'NWI: vegetated (teal) / ponds etc. (blue)', false);
  if (SOIL_ASSET) {
    Map.addLayer(ee.FeatureCollection(SOIL_ASSET).style({color: '8b5a2b', fillColor: '00000000', width: 1}),
                 {}, 'Soil polygons', false);
  }
  Map.addLayer(chO.select('newBare').selfMask(), {palette: ['ff9900']}, 'New bare (orange)', false);
  Map.addLayer(chO.select('new').selfMask(), {palette: ['ff0000']}, 'New impervious (red)', true);
}

// ============================================================
// MODE: RUNOFF - extra storm runoff from the new impervious / bare ground, per basin.
// SCS curve number method: S = 1000/CN - 10, Ia = 0.2 S,
//   Q = (P - Ia)^2 / (P + 0.8 S)   (inches; Q = 0 when P <= Ia)
// Extra runoff (delta-Q) is only counted on pixels the map calls NEW:
//   new impervious: Q(98) - Q(CN of 2013 cover: woods, or graded if bare in 2013)
//   new bare:       Q(graded) - Q(woods)
// Dual soil groups (A/D, B/D, C/D) are run two ways:
//   'und' = undrained -> treated as D;  'dr' = drained -> treated as the first letter.
// Soil "no group" (water, urban land, pits) is treated as D in both runs.
// Output volumes are acre-feet (acre-inches / 12); map pixels, NOT error-adjusted.
// ============================================================
if (MODE === 'RUNOFF') {
  if (!(P_IN > 0)) { throw new Error('Set P_IN (inches) from NOAA Atlas 14 before running RUNOFF.'); }
  var ACR = 4046.8564224;
  var chR = ee.Image(CHANGE_ASSET);
  var okR = chR.select('shadow').eq(0).and(tidalKeep().keep);
  var newImpR = chR.select('new');
  var newBareR = chR.select('newBare');
  var cls13R = chR.select('cls2013');

  function strR(f, field) {
    return ee.String(ee.Algorithms.If(f.get(field), f.get(field), ''));
  }
  var HSG_R = {'A': 1, 'B': 2, 'C': 3, 'D': 4, 'A/D': 5, 'B/D': 6, 'C/D': 7};
  var soilsR = ee.FeatureCollection(SOIL_ASSET).filterBounds(region).map(function (f) {
    return f.set('code', ee.Dictionary(HSG_R).get(strR(f, SOIL_FIELD).trim(), 0));
  });
  var soilCode = ee.Image(0).paint(soilsR, 'code');
  //                       codes: 0 none, 1 A, 2 B, 3 C, 4 D, 5 A/D, 6 B/D, 7 C/D  -> letter 1..4 = A..D
  var letterUnd = soilCode.remap([0, 1, 2, 3, 4, 5, 6, 7], [4, 1, 2, 3, 4, 4, 4, 4]);
  var letterDr  = soilCode.remap([0, 1, 2, 3, 4, 5, 6, 7], [4, 1, 2, 3, 4, 1, 2, 3]);

  function cnImg(table, letter) {
    return letter.remap([1, 2, 3, 4], [table.A, table.B, table.C, table.D]).toFloat();
  }
  function qImg(cn) {                                   // runoff depth, inches
    var S = ee.Image(1000).toFloat().divide(cn).subtract(10);
    var excess = ee.Image(P_IN).toFloat().subtract(S.multiply(0.2)).max(0);
    return excess.pow(2).divide(ee.Image(P_IN).toFloat().add(S.multiply(0.8)));
  }
  function deltaQ(letter) {                             // [delta-Q new imp, delta-Q new bare], inches
    var cnVeg = cnImg(CN_VEG, letter);
    var cnBare = cnImg(CN_BARE, letter);
    var cnBefore = cnVeg.where(cls13R.eq(2), cnBare);   // new imp on ground already bare in 2013
    var qImp = qImg(ee.Image(CN_IMP).toFloat());
    return [qImp.subtract(qImg(cnBefore)).multiply(newImpR),
            qImg(cnBare).subtract(qImg(cnVeg)).multiply(newBareR)];
  }
  var acresPx = ee.Image.pixelArea().divide(ACR)
    .updateMask(chR.select('new').mask()).updateMask(okR);
  var dUnd = deltaQ(letterUnd), dDr = deltaQ(letterDr);
  var vols = ee.Image.cat([                             // acre-feet per pixel
    acresPx.multiply(dUnd[0]).divide(12).rename('v_imp_und'),
    acresPx.multiply(dUnd[1]).divide(12).rename('v_bare_und'),
    acresPx.multiply(dDr[0]).divide(12).rename('v_imp_dr'),
    acresPx.multiply(dDr[1]).divide(12).rename('v_bare_dr')
  ]);

  function basinNamesR(fc, idField) {
    var ids = fc.aggregate_array(idField).map(function (i) { return ee.Number(i).int().format(); });
    return ee.Dictionary.fromLists(ids, fc.aggregate_array('name')).set('0', 'outside all basins');
  }
  function sumVolumes(catImg, level, names) {
    var res = vols.addBands(catImg.toInt().rename('cat')).reduceRegion({
      reducer: ee.Reducer.sum().repeat(4).group({groupField: 4, groupName: 'cat'}),
      geometry: region, crs: CRS, scale: 1, maxPixels: 1e12, tileScale: 8
    });
    return ee.FeatureCollection(ee.List(res.get('groups')).map(function (g) {
      g = ee.Dictionary(g);
      var s = ee.List(g.get('sum'));
      var code = ee.Number(g.get('cat')).int();
      var iu = ee.Number(s.get(0)), bu = ee.Number(s.get(1));
      var id = ee.Number(s.get(2)), bd = ee.Number(s.get(3));
      return ee.Feature(null, {
        level: level, code: code,
        category: ee.Dictionary(names).get(code.format(), 'unknown'),
        imp_und_af: iu, bare_und_af: bu, total_und_af: iu.add(bu),
        imp_dr_af: id, bare_dr_af: bd, total_dr_af: id.add(bd)
      });
    }));
  }

  var runoffTables = [];
  var subsR = ee.FeatureCollection(BASIN_SUB_ASSET);
  runoffTables.push(sumVolumes(ee.Image(0).paint(subsR, 'sub_id'), 'basin_sub', basinNamesR(subsR, 'sub_id')));
  if (BASIN_ASSET) {
    var basR = ee.FeatureCollection(BASIN_ASSET);
    runoffTables.push(sumVolumes(ee.Image(0).paint(basR, 'grp_id'), 'basin_l1', basinNamesR(basR, 'grp_id')));
  }
  Export.table.toDrive({
    collection: ee.FeatureCollection(runoffTables).flatten(),
    description: 'runoff_basins_v3b_west', fileFormat: 'CSV',
    selectors: ['level', 'code', 'category', 'imp_und_af', 'bare_und_af', 'total_und_af',
                'imp_dr_af', 'bare_dr_af', 'total_dr_af']
  });
  print('Tasks tab: RUN runoff_basins_v3b_west.');

  // Quick reference table for the write-up: extra runoff depth per acre converted, inches.
  function qNum(cn) { var S = 1000 / cn - 10, Ia = 0.2 * S;
                      return P_IN > Ia ? Math.pow(P_IN - Ia, 2) / (P_IN + 0.8 * S) : 0; }
  var ref = ['A', 'B', 'C', 'D'].map(function (k) {
    return k + ':  woods Q=' + qNum(CN_VEG[k]).toFixed(2) + ' in,  pavement Q=' + qNum(CN_IMP).toFixed(2) +
      ' in,  woods->pavement adds ' + (qNum(CN_IMP) - qNum(CN_VEG[k])).toFixed(2) +
      ' in,  woods->graded adds ' + (qNum(CN_BARE[k]) - qNum(CN_VEG[k])).toFixed(2) + ' in';
  });
  print('Curve number check for P = ' + P_IN + ' in:', ref);

  Map.centerObject(region, 12);
  Map.addLayer(dUnd[0].add(dUnd[1]).updateMask(okR).selfMask(),
               {min: 0, max: 8, palette: ['ffffcc', 'fd8d3c', 'bd0026']},
               'Extra runoff depth, undrained soils (in)', true);
  Map.addLayer(subsR.style({color: '000000', fillColor: '00000000', width: 1}), {}, 'Sub-basins', true);
}

// ============================================================
// MODE: PONDS - new open water 2013 -> 2023 (visible new stormwater storage), per basin.
// Water in a year = classified vegetation/water (class 0) AND NDWI > POND_NDWI.
//   (class 0 rules out dark pavement; NDWI separates water from vegetation.)
// New pond = water in 2023, not water in 2013, after:
//   - an "opening" (shrink then grow by POND_OPEN_PX) that deletes thin slivers from
//     shorelines shifting 1-3 m between the two photos, and
//   - dropping patches smaller than POND_MIN_M2.
// The shadow mask is NOT applied here: dark water would be thrown out as "shadow".
// Tidal areas are masked as everywhere else. Acres are map pixels, not error-checked:
// spot-check the exported outlines before trusting the totals.
// Storage is NOT computed here (it is pond area x an assumed depth, done afterwards).
// ============================================================
if (MODE === 'PONDS') {
  if (POND_MIN_M2 > 1024) { throw new Error('POND_MIN_M2 must be 1024 or less (Earth Engine limit).'); }
  var ACP = 4046.8564224;
  var chP = ee.Image(CHANGE_ASSET);

  // Water / new-pond bands for any area (heavy at 1 m - only used on the small preview box
  // or inside the batch export, never as a live layer over the whole corridor).
  function pondBandsFor(area) {
    function waterYear(year, clsBand) {
      var ndwi = tilesFor(year).filterBounds(area).mosaic().clip(area).normalizedDifference(['G', 'N']);
      var clsOk = POND_REQUIRE_CLASS0 ? chP.select(clsBand).eq(0) : ee.Image(1);
      return ndwi.gt(POND_NDWI).and(clsOk)
        .unmask(0).clip(area).reproject({crs: CRS, scale: 1});
    }
    var w13 = waterYear(YEAR_OLD, 'cls2013');
    var w23 = waterYear(YEAR_NEW, 'cls2023');
    var newWater = w23.and(w13.not()).reproject({crs: CRS, scale: 1});
    var opened = newWater
      .focalMin(POND_OPEN_PX, 'square', 'pixels').reproject({crs: CRS, scale: 1})
      .focalMax(POND_OPEN_PX, 'square', 'pixels').reproject({crs: CRS, scale: 1})
      .and(newWater).reproject({crs: CRS, scale: 1});
    var bigEnough = opened.selfMask().connectedPixelCount(POND_MIN_M2, true).gte(POND_MIN_M2);
    var newPond = opened.and(bigEnough.unmask(0));
    return ee.Image.cat([w13.rename('w13'), w23.rename('w23'), newPond.rename('newPond')]).toByte();
  }

  function pondLayers(img, rgbToo) {
    if (rgbToo) {
      Map.addLayer(tilesFor(YEAR_OLD).mosaic(), rgb, 'VIEW ' + YEAR_OLD, false);
      Map.addLayer(tilesFor(YEAR_NEW).mosaic(), rgb, 'VIEW ' + YEAR_NEW, true);
    }
    Map.addLayer(img.select('w13').selfMask(), {palette: ['1f78b4']}, 'Water 2013 (dark blue)', false);
    Map.addLayer(img.select('w23').selfMask(), {palette: ['a6cee3']}, 'Water 2023 (light blue)', false);
    Map.addLayer(img.select('newPond').selfMask(), {palette: ['00ffff']}, 'NEW POND (cyan)', true);
  }

  if (POND_STEP === 'PREVIEW') {
    var pt = ee.Geometry.Point(POND_PREVIEW_LONLAT);
    var box = pt.buffer(POND_PREVIEW_M / 2).bounds();
    var prev = pondBandsFor(box);
    Map.centerObject(pt, 17);
    pondLayers(prev, true);
    Map.addLayer(ee.Image().paint(box, 0, 2), {palette: ['yellow']}, 'Preview box');
    // Diagnostic layers (off): click a pond with the Inspector to read their values.
    var ndwiVis = {min: -0.4, max: 0.4, palette: ['8c510a', 'f5f5f5', '01665e']};
    [[YEAR_OLD, 'cls2013'], [YEAR_NEW, 'cls2023']].forEach(function (yc) {
      var nd = tilesFor(yc[0]).filterBounds(box).mosaic().normalizedDifference(['G', 'N']).clip(box);
      Map.addLayer(nd.rename('ndwi_' + yc[0]), ndwiVis, 'NDWI ' + yc[0] + ' (Inspector)', false);
      Map.addLayer(chP.select(yc[1]).clip(box), CLASS_VIS, 'Class ' + yc[0] + ' 0 veg/1 imp/2 bare (Inspector)', false);
    });
    var prevAc = ee.Image.pixelArea().divide(ACP).multiply(prev.select(['w13', 'w23', 'newPond']))
      .reduceRegion({reducer: ee.Reducer.sum(), geometry: box, crs: CRS, scale: 1, maxPixels: 1e9});
    print('Preview box acres (water 2013, water 2023, new pond):', prevAc);
    print('To move the box: click a spot with the Inspector, copy lon/lat into POND_PREVIEW_LONLAT, Run.');
    print('Tidal mask is not applied in the preview (it is in EXPORT/TABLES).');
  }

  if (POND_STEP === 'EXPORT') {
    var full = pondBandsFor(region).updateMask(tidalKeep().keep).updateMask(chP.select('new').mask());
    Export.image.toAsset({
      image: full, description: 'new_ponds_west_v1', assetId: POND_ASSET,
      region: region, crs: CRS, scale: 1, maxPixels: 1e11,
      pyramidingPolicy: {'.default': 'max'}          // small ponds stay visible when zoomed out
    });
    print('Tasks tab: RUN new_ponds_west_v1. When it finishes, set POND_STEP = \'TABLES\'.');
    print('Settings used: NDWI >', POND_NDWI, ' min pond m2:', POND_MIN_M2, ' opening px:', POND_OPEN_PX);
  }

  if (POND_STEP === 'TABLES') {
    var pa = ee.Image(POND_ASSET);
    var paP = ee.Image.pixelArea().updateMask(pa.select('newPond').mask());
    var pondBands = ee.Image.cat([
      paP.multiply(pa.select('newPond')).rename('a_pond'),
      paP.multiply(pa.select('w13')).rename('a_w13'),
      paP.multiply(pa.select('w23')).rename('a_w23')
    ]);
    function basinNamesP(fc, idField) {
      var ids = fc.aggregate_array(idField).map(function (i) { return ee.Number(i).int().format(); });
      return ee.Dictionary.fromLists(ids, fc.aggregate_array('name')).set('0', 'outside all basins');
    }
    function sumPonds(catImg, level, names) {
      var res = pondBands.addBands(catImg.toInt().rename('cat')).reduceRegion({
        reducer: ee.Reducer.sum().repeat(3).group({groupField: 3, groupName: 'cat'}),
        geometry: region, crs: CRS, scale: 1, maxPixels: 1e12, tileScale: 8
      });
      return ee.FeatureCollection(ee.List(res.get('groups')).map(function (g) {
        g = ee.Dictionary(g);
        var sm = ee.List(g.get('sum'));
        var code = ee.Number(g.get('cat')).int();
        return ee.Feature(null, {
          level: level, code: code,
          category: ee.Dictionary(names).get(code.format(), 'unknown'),
          new_pond_ac: ee.Number(sm.get(0)).divide(ACP),
          water2013_ac: ee.Number(sm.get(1)).divide(ACP),
          water2023_ac: ee.Number(sm.get(2)).divide(ACP)
        });
      }));
    }
    var pondTables = [];
    var subsP = ee.FeatureCollection(BASIN_SUB_ASSET);
    pondTables.push(sumPonds(ee.Image(0).paint(subsP, 'sub_id'), 'basin_sub', basinNamesP(subsP, 'sub_id')));
    if (BASIN_ASSET) {
      var basP = ee.FeatureCollection(BASIN_ASSET);
      pondTables.push(sumPonds(ee.Image(0).paint(basP, 'grp_id'), 'basin_l1', basinNamesP(basP, 'grp_id')));
    }
    Export.table.toDrive({
      collection: ee.FeatureCollection(pondTables).flatten(),
      description: 'ponds_basins_v3_west', fileFormat: 'CSV',
      selectors: ['level', 'code', 'category', 'new_pond_ac', 'water2013_ac', 'water2023_ac']
    });
    var pondVec = pa.select('newPond').selfMask().toInt().reduceToVectors({
      geometry: region, crs: CRS, scale: 1, geometryType: 'polygon', eightConnected: true,
      labelProperty: 'pond', maxPixels: 1e10, tileScale: 16
    }).map(function (f) { return f.set('area_ac', f.geometry().area(1).divide(ACP)); });
    Export.table.toDrive({collection: pondVec, description: 'new_ponds_v3_west', fileFormat: 'SHP'});
    print('Tasks tab: RUN ponds_basins_v3_west (CSV) and new_ponds_v3_west (SHP for QGIS).');

    Map.centerObject(region, 12);
    pondLayers(pa, false);
    Map.addLayer(subsP.style({color: 'ffff00', fillColor: '00000000', width: 1}), {}, 'Sub-basins', false);
  }
}

// ============================================================
// MODE: NLCD - independent cross-check with Annual NLCD (30 m)
// Compare 'added' with the adjusted area from the accuracy work
// (~6,725 acres new constructed impervious). NLCD is coarser and measures
// percent impervious per 30 m cell, so expect the same ballpark, not a match.
// ============================================================
if (MODE === 'NLCD') {
  var ACn = 4046.8564224;
  var nl = ee.ImageCollection(NLCD_IMP);
  function nlcdYear(y) {
    var c = nl.filter(ee.Filter.stringContains('system:index', String(y)));
    print('NLCD images matched for ' + y + ' (want exactly one):', c.aggregate_array('system:index'));
    return c.mosaic().select(0);
  }
  var i13 = nlcdYear(YEAR_OLD);
  var i23 = nlcdYear(YEAR_NEW);
  var valid = i13.lte(100).and(i23.lte(100)).and(tidalKeep().keep);   // >100 = no data
  var paN = ee.Image.pixelArea().divide(100);                         // percent -> area
  var d = i23.subtract(i13);
  var sumsN = ee.Image.cat([
    d.max(0).multiply(paN).rename('added'),        // gross: only cells that gained
    d.multiply(paN).rename('net'),                 // gains minus losses
    i13.multiply(paN).rename('total2013'),
    i23.multiply(paN).rename('total2023')
  ]).updateMask(valid).reduceRegion({
    reducer: ee.Reducer.sum(), geometry: region,
    crs: nl.first().projection(), maxPixels: 1e10
  });
  print('NLCD impervious, acres (study region, tidal masked):',
        sumsN.map(function (k, v) { return ee.Number(v).divide(ACn).round(); }));

  Map.centerObject(region, 12);
  Map.addLayer(d.updateMask(valid).updateMask(d.gt(0)),
               {min: 0, max: 80, palette: ['ffffcc', 'fd8d3c', '800026']},
               'NLCD impervious gain 2013-2023 (%)', true);
}

// ============================================================
// Helpers
// ============================================================

// Cross-validation points the model got wrong.
function wrongOnly(cv) {
  return cv.map(function (f) {
    return f.set('wrong', ee.Number(f.get('class')).neq(ee.Number(f.get('pred'))));
  }).filter(ee.Filter.eq('wrong', 1));
}

// "26 of 38 (68%)" for points of true class `truth` predicted as `pred`.
function shareText(cv, truth, pred) {
  var t = cv.filter(ee.Filter.eq('class', truth));
  var n = t.size();
  var k = t.filter(ee.Filter.eq('pred', pred)).size();
  return ee.String(k.format()).cat(' of ').cat(n.format()).cat(' (')
    .cat(k.divide(n).multiply(100).format('%.0f')).cat('%)');
}

// 5-fold cross-validation for one year. Prints the 3 x 3 confusion matrix
// (rows = truth 0/1/2, columns = predicted 0/1/2) plus the error rates that
// matter, and returns every test point with its prediction ('pred').
function crossValidate(img, coll, label) {
  var s = img.sampleRegions({collection: coll, properties: ['class', 'src'],
                             scale: 1, projection: CRS, geometries: true})
             .randomColumn('r', 7);
  var parts = ee.List.sequence(0, 4).map(function (k) {
    k = ee.Number(k);
    var lo = k.multiply(0.2), hi = k.add(1).multiply(0.2);
    var test = s.filter(ee.Filter.and(ee.Filter.gte('r', lo), ee.Filter.lt('r', hi)));
    var train = s.filter(ee.Filter.or(ee.Filter.lt('r', lo), ee.Filter.gte('r', hi)));
    var rf = ee.Classifier.smileRandomForest(100)
      .train(train, 'class', img.bandNames());
    return test.classify(rf, 'pred');
  });
  var cv = ee.FeatureCollection(parts).flatten();
  print(label + ' confusion matrix (rows = truth 0 veg / 1 imp / 2 bare; columns = predicted):',
        cv.errorMatrix('class', 'pred', [0, 1, 2]).array());
  print(label + '  bare called bare:       ', shareText(cv, 2, 2));
  print(label + '  bare called impervious: ', shareText(cv, 2, 1));
  print(label + '  veg called impervious:  ', shareText(cv, 0, 1));
  print(label + '  impervious called bare: ', shareText(cv, 1, 2));
  return cv;
}