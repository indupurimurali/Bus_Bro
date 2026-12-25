/**
 * Bilingual English & Telugu (తెలుగు) dictionary for BUS_BRO Visakhapatnam.
 */
export type AppLanguage = 'en' | 'te';

export const LANGUAGE_STORAGE_KEY = 'busbro_lang_v1';

export function loadSavedLanguage(): AppLanguage {
  if (typeof window === 'undefined') return 'en';
  try {
    const raw = window.localStorage.getItem(LANGUAGE_STORAGE_KEY);
    if (raw === 'te' || raw === 'en') return raw;
    const browserLangs = [
      ...(Array.isArray(navigator.languages) ? navigator.languages : []),
      navigator.language || '',
    ];
    if (browserLangs.some((l) => l.toLowerCase().startsWith('te'))) {
      return 'te';
    }
    return 'en';
  } catch {
    return 'en';
  }
}

export function saveLanguage(lang: AppLanguage): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, lang);
  } catch {
    // Ignore storage errors
  }
}

export interface TranslationStrings {
  // Navigation
  liveMap: string;
  navigate: string;
  fleetRoster: string;
  routesAndStops: string;
  alerts: string;
  navMap: string;
  navNavigate: string;
  navFleet: string;
  navRoutes: string;
  navAlerts: string;
  signIn: string;
  signOut: string;

  // Live / Cache / Fallback status
  liveGps: string;
  liveBadge: string;
  liveTag: string;
  scheduledNotLive: string;
  scheduledShort: string;
  scheduledTag: string;
  lastUpdated: string;
  staleDataNotice: string;
  scheduledFallbackNotice: string;
  liveDataMissing: string;

  // Commuter features & actions
  stopsNearMe: string;
  favourites: string;
  favouriteRoutes: string;
  favouriteStops: string;
  addFavourite: string;
  removeFavourite: string;
  noFavouritesYet: string;
  starToPin: string;
  arrivalBoard: string;
  nextBuses: string;
  next3Buses: string;
  noUpcomingBuses: string;
  noArrivals: string;
  minWalk: string;
  walkMin: string;
  usingGps: string;
  locating: string;
  locatingYou: string;
  pickLandmark: string;
  useMyLocation: string;
  locationDenied: string;
  locationDeniedTitle: string;
  locationDeniedHint: string;
  allowLocationTitle: string;
  allowLocationDesc: string;
  allowLocationBtn: string;
  waitingForPermission: string;
  enableInBrowserHint: string;
  tryAgain: string;
  gpsActive: string;
  gpsTimeout: string;
  outsideVizagHint: string;
  chooseLandmark: string;
  followBus: string;
  backToMap: string;
  towards: string;
  routeFilter: string;
  filterByRoute: string;
  allRoutes: string;
  allVizag: string;
  savedOnly: string;
  noBusesMatch: string;
  resetFilters: string;
  nextStop: string;
  askAi: string;
  viewOnMap: string;
  darkMode: string;
  lightMode: string;
  refresh: string;
  vizagLiveBuses: string;
  activeBuses: string;
  vizagRoutes: string;
  vehicles: string;
  stopAlertsArmed: string;
  northbound: string;
  eastbound: string;
  southbound: string;
  westbound: string;
  recenter: string;
  report: string;
  arrivingNow: string;
  searchPlaceholder: string;
  close: string;

  // Extended commuter features
  searchTab: string;
  mapTab: string;
  followTab: string;
  routesTab: string;
  alertsTab: string;
  estimatedFare: string;
  fareNote: string;
  transferOption: string;
  noDirectRoute: string;
  changeAt: string;
  thenTake: string;
  stopsApprox: string;
  installApp: string;
  installIosTitle: string;
  installIosBody: string;
  offlineBanner: string;
  browserAlerts: string;
  enableAlerts: string;
  alertsEnabled: string;
  alertsBlocked: string;
  alertsUnsupported: string;
  soundChime: string;
  vibrationAlert: string;
  defaultLeadTime: string;
  testAlert: string;
  savedRouteWatches: string;
  savedRouteWatchesDesc: string;
  noSavedRoutesYet: string;
  noSavedRoutesDesc: string;
  activeAdvisories: string;
  noActiveAdvisories: string;
  publishAdvisory: string;
  dismissAlert: string;
  recentAlertsLog: string;
  routesAndStopsTitle: string;
  routesAndStopsSubtitle: string;
  routesSegment: string;
  stopsSegment: string;
  searchRoutesOrStops: string;
  // Pass 3: Timetables, Walking, Smart Commute, Sync, Crowd & Readability
  timetable: string;
  firstBus: string;
  lastBus: string;
  frequency: string;
  upcomingDepartures: string;
  walkDirections: string;
  walkHead: string;
  largeText: string;
  standardText: string;
  morningCommute: string;
  eveningReturn: string;
  exportCommutes: string;
  importCommutes: string;
  syncedToCloud: string;
  crowdSeats: string;
  crowdStanding: string;
  crowdFull: string;
  changeRoute: string;
  reportIncident: string;
  recentSearches: string;
  clear: string;
  mapStyle: string;
  mapLayers: string;
  fitCity: string;
  quickAccess: string;
  pinMyLocation: string;
  readEtaTelugu: string;
  stopVoice: string;
  voiceAlertsTelugu: string;
  testVoiceTelugu: string;
  voiceUnsupported: string;
  compareTripCosts: string;
  passSavings: string;
  monthlyPass: string;
  studentPass: string;
  pinnedStops: string;
  fastest: string;
  cheapest: string;
  onTime: string;
  previewPath: string;
  hidePath: string;
  voiceSearch: string;
  listening: string;
  voiceSpeed: string;
  autoReadStop: string;
  quietHours: string;
  weekdaysOnly: string;
  dataSaver: string;
  dashboard: string;
  dashboardShort: string;
  dashboardTitle: string;
  kpiActiveBuses: string;
  kpiAvgSpeed: string;
  kpiRoutesActive: string;
  kpiAdvisories: string;
  corridorPerformance: string;
  fleetSpeedDistribution: string;
  yourCommuteHub: string;
  compareCorridors: string;
  exportCsv: string;
  customizeDashboard: string;
  bunchingDetected: string;
  liveTrends: string;
  wakeLockOn: string;
  wakeLockOff: string;
  safetyShare: string;
  qrCard: string;
  printCard: string;
  stopNotes: string;
  addNotePlaceholder: string;
  postNote: string;
  startupTab: string;
  refreshInterval: string;
  tagTraffic: string;
  tagAcOk: string;
  tagAcOff: string;
  tagBreakdown: string;
  tagMissedStop: string;
  leaveNow: string;
  walkNow: string;
  leaveInMin: string;
  backupBus: string;
  sunlightMode: string;
  quickJump: string;
  commandSearchPlaceholder: string;
  noQuickMatches: string;
  hubsLabel: string;
}

const EN: TranslationStrings = {
  liveMap: 'Live Map',
  navigate: 'Follow Bus',
  fleetRoster: 'Fleet Roster',
  routesAndStops: 'Routes & Stops',
  alerts: 'Alerts',
  navMap: 'Live Map',
  navNavigate: 'Follow Bus',
  navFleet: 'Fleet Roster',
  navRoutes: 'Routes & Stops',
  navAlerts: 'Alerts',
  signIn: 'Sign In',
  signOut: 'Sign Out',

  liveGps: 'Live GPS',
  liveBadge: 'Live',
  liveTag: 'Live',
  scheduledNotLive: 'Scheduled, not live',
  scheduledShort: 'Scheduled',
  scheduledTag: 'Scheduled, not live',
  lastUpdated: 'Last updated',
  staleDataNotice: 'Live feed delayed — showing last cached Visakhapatnam bus positions.',
  scheduledFallbackNotice: 'Live APSRTC GPS unavailable — showing scheduled timetable (not live).',
  liveDataMissing: 'Live bus data is currently missing or delayed.',

  stopsNearMe: 'Stops Near Me',
  favourites: 'Favourites',
  favouriteRoutes: 'Favourite Routes',
  favouriteStops: 'Favourite Stops',
  addFavourite: 'Add to Favourites',
  removeFavourite: 'Remove Favourite',
  noFavouritesYet: 'No favourites yet',
  starToPin: 'Star any route or bus stop to pin live ETAs here.',
  arrivalBoard: 'Arrival Board',
  nextBuses: 'Next 3 Buses',
  next3Buses: 'Next 3 Buses',
  noUpcomingBuses: 'No buses scheduled at this stop right now.',
  noArrivals: 'No upcoming buses for this stop right now.',
  minWalk: 'min walk',
  walkMin: 'min walk',
  usingGps: 'Using your phone GPS',
  locating: 'Locating...',
  locatingYou: 'Finding nearest Visakhapatnam bus stops...',
  pickLandmark: 'Pick a Visakhapatnam landmark',
  useMyLocation: 'Use My Location',
  locationDenied: 'Location permission is blocked.',
  locationDeniedTitle: 'Location access unavailable',
  locationDeniedHint: 'Pick a nearby Visakhapatnam landmark to find stops around it:',
  allowLocationTitle: 'Allow Location Permission',
  allowLocationDesc: 'Share your current GPS location to find the nearest Visakhapatnam APSRTC bus stops and walking times.',
  allowLocationBtn: 'Allow Location Access',
  waitingForPermission: 'Waiting for browser location permission...',
  enableInBrowserHint: 'Allow Location in your browser site settings (tap the lock/settings icon in the address bar), then tap Try Again — or pick a landmark below.',
  tryAgain: 'Try Again',
  gpsActive: 'Live GPS Active',
  gpsTimeout: 'Could not lock GPS signal right now. Tap Try Again or choose a landmark below.',
  outsideVizagHint: 'Your GPS is outside Visakhapatnam — showing closest Vizag stops by distance, or tap a local landmark:',
  chooseLandmark: 'Use landmark instead',
  followBus: 'Follow Bus',
  backToMap: 'Back to Map',
  towards: 'Towards',
  routeFilter: 'Filter by Route',
  filterByRoute: 'Filter by route',
  allRoutes: 'All Routes',
  allVizag: 'All Vizag',
  savedOnly: 'Favourites',
  noBusesMatch: 'No Visakhapatnam buses match this filter.',
  resetFilters: 'Reset filters',
  nextStop: 'Next stop',
  askAi: 'Ask AI',
  viewOnMap: 'View on Map',
  darkMode: 'Dark Mode',
  lightMode: 'Light Mode',
  refresh: 'Refresh',
  vizagLiveBuses: 'Vizag Buses',
  activeBuses: 'APSRTC Active',
  vizagRoutes: 'Vizag Routes',
  vehicles: 'buses',
  stopAlertsArmed: 'Stop Alerts',
  northbound: 'Northbound',
  eastbound: 'Eastbound',
  southbound: 'Southbound',
  westbound: 'Westbound',
  recenter: 'Re-center',
  report: 'Report',
  arrivingNow: 'Arriving',
  searchPlaceholder: 'Search route no., bus, or stop...',
  close: 'Close',
  searchTab: 'Search',
  mapTab: 'Map',
  followTab: 'Follow',
  routesTab: 'Routes',
  alertsTab: 'Alerts',
  estimatedFare: 'Estimated Fare',
  fareNote: 'Approx. APSRTC city stage fare',
  transferOption: '1-Transfer Suggestion',
  noDirectRoute: 'No direct bus found for this pair',
  changeAt: 'Change at',
  thenTake: 'then take',
  stopsApprox: 'stops approx',
  installApp: 'Install App',
  installIosTitle: 'Install BUS_BRO on iPhone / iPad',
  installIosBody: 'Tap Share in Safari, then choose Add to Home Screen for instant access and offline stops.',
  offlineBanner: 'Offline mode — showing cached Vizag stops & routes.',
  browserAlerts: 'Browser Push Alerts',
  enableAlerts: 'Enable Alerts',
  alertsEnabled: 'Push On',
  alertsBlocked: 'Blocked in browser',
  alertsUnsupported: 'In-app alerts only',
  soundChime: 'Sound chime',
  vibrationAlert: 'Vibration',
  defaultLeadTime: 'Alert lead time',
  testAlert: 'Preview alert',
  savedRouteWatches: 'Saved Route Arrival Alerts',
  savedRouteWatchesDesc: 'Choose a stop and lead time on any saved APSRTC route. You get an alert as soon as a live bus enters that window.',
  noSavedRoutesYet: 'No saved routes yet',
  noSavedRoutesDesc: 'Save any live Vizag route from Search, Live Map, or Routes & Stops to arm arrival alerts.',
  activeAdvisories: 'Live Service Advisories',
  noActiveAdvisories: 'All tracked Vizag corridors are operating normally.',
  publishAdvisory: 'Publish Advisory',
  dismissAlert: 'Dismiss',
  recentAlertsLog: 'Recent Alerts',
  routesAndStopsTitle: 'Visakhapatnam APSRTC Routes & Stops',
  routesAndStopsSubtitle: 'Browse Vizag corridors, check approximate fares, star favourite stops, or arm arrival alerts.',
  routesSegment: 'Routes',
  stopsSegment: 'Stops',
  searchRoutesOrStops: 'Search route no., corridor, or stop...',
  timetable: 'Timetable',
  firstBus: 'First bus',
  lastBus: 'Last bus',
  frequency: 'Frequency',
  upcomingDepartures: 'Upcoming departures today',
  walkDirections: 'Walk',
  walkHead: 'Head',
  largeText: 'Larger Text',
  standardText: 'Normal Text',
  morningCommute: 'Morning commute pick',
  eveningReturn: 'Evening return pick',
  exportCommutes: 'Export',
  importCommutes: 'Import',
  syncedToCloud: 'Synced',
  crowdSeats: 'Seats',
  crowdStanding: 'Standing',
  crowdFull: 'Full',
  changeRoute: 'Change Route',
  reportIncident: 'Report an Incident',
  recentSearches: 'Recent Searches',
  clear: 'Clear',
  mapStyle: 'Map Style',
  mapLayers: 'Map Layers & Tracking',
  fitCity: 'Fit City',
  quickAccess: 'Quick Access',
  pinMyLocation: 'Tap Map to Pin My Exact Location',
  readEtaTelugu: 'Speak in Telugu',
  stopVoice: 'Stop audio',
  voiceAlertsTelugu: 'Telugu Voice ETA',
  testVoiceTelugu: 'Test Telugu voice',
  voiceUnsupported: 'Speech not supported in this browser',
  compareTripCosts: 'Bus vs Auto vs Cab',
  passSavings: 'Monthly pass savings',
  monthlyPass: 'General Pass',
  studentPass: 'Student Pass',
  pinnedStops: 'Pinned Favourite Stops',
  fastest: 'Fastest',
  cheapest: 'Cheapest',
  onTime: 'on-time',
  previewPath: 'Preview Path',
  hidePath: 'Hide Map',
  voiceSearch: 'Voice search',
  listening: 'Listening...',
  voiceSpeed: 'Voice speed',
  autoReadStop: 'Auto-read stop ETA',
  quietHours: 'Quiet hours',
  weekdaysOnly: 'Weekdays only',
  dataSaver: 'Battery / Data saver',
  dashboard: 'Dashboard',
  dashboardShort: 'Dash',
  dashboardTitle: 'Visakhapatnam Transit Dashboard',
  kpiActiveBuses: 'Active buses',
  kpiAvgSpeed: 'Average fleet speed',
  kpiRoutesActive: 'Routes running',
  kpiAdvisories: 'Service advisories',
  corridorPerformance: 'Live corridor performance',
  fleetSpeedDistribution: 'Fleet speed distribution',
  yourCommuteHub: 'Your commute hub',
  compareCorridors: 'Compare corridors',
  exportCsv: 'Export CSV',
  customizeDashboard: 'Customize',
  bunchingDetected: 'Bus bunching detected',
  liveTrends: 'Live fleet trend',
  wakeLockOn: 'Screen awake',
  wakeLockOff: 'Keep awake',
  safetyShare: 'Safety share',
  qrCard: 'QR Card',
  printCard: 'Print Card',
  stopNotes: 'Quick stop notes',
  addNotePlaceholder: 'Share a short tip (e.g. bus bay moved)...',
  postNote: 'Post',
  startupTab: 'Default start screen',
  refreshInterval: 'Refresh rate',
  tagTraffic: 'Traffic delay',
  tagAcOk: 'AC OK',
  tagAcOff: 'AC off',
  tagBreakdown: 'Breakdown',
  tagMissedStop: 'Missed stop',
  leaveNow: 'Leave now',
  walkNow: 'Hurry — walk now',
  leaveInMin: 'Leave in',
  backupBus: 'Backup if missed',
  sunlightMode: 'Sunlight Mode',
  quickJump: 'Quick Jump',
  commandSearchPlaceholder: 'Jump to tabs, Vizag hubs, routes, stops, or actions...',
  noQuickMatches: 'No matching commands, routes, or stops.',
  hubsLabel: 'Vizag Hubs',
};

const TE: TranslationStrings = {
  liveMap: 'లైవ్ మ్యాప్',
  navigate: 'బస్సు ఫాలో',
  fleetRoster: 'బస్సుల జాబితా',
  routesAndStops: 'రూట్లు & స్టాప్లు',
  alerts: 'అలర్ట్లు',
  navMap: 'లైవ్ మ్యాప్',
  navNavigate: 'బస్సు ఫాలో',
  navFleet: 'బస్సుల జాబితా',
  navRoutes: 'రూట్లు & స్టాప్లు',
  navAlerts: 'అలర్ట్లు',
  signIn: 'సైన్ ఇన్',
  signOut: 'సైన్ అవుట్',

  liveGps: 'లైవ్ GPS',
  liveBadge: 'లైవ్',
  liveTag: 'లైవ్',
  scheduledNotLive: 'షెడ్యూల్ సమయం, లైవ్ కాదు',
  scheduledShort: 'షెడ్యూల్',
  scheduledTag: 'షెడ్యూల్, లైవ్ కాదు',
  lastUpdated: 'చివరిగా అప్‌డేట్',
  staleDataNotice: 'లైవ్ ఫీడ్ ఆలస్యమైంది — చివరిగా సేవ్ అయిన వైజాగ్ బస్సుల సమాచారం చూపిస్తున్నాము.',
  scheduledFallbackNotice: 'లైవ్ APSRTC GPS అందుబాటులో లేదు — షెడ్యూల్ టైమ్‌టేబుల్ చూపిస్తున్నాము (లైవ్ కాదు).',
  liveDataMissing: 'లైవ్ బస్సు డేటా ప్రస్తుతం అందుబాటులో లేదు లేదా ఆలస్యమైంది.',

  stopsNearMe: 'నా దగ్గర స్టాప్లు',
  favourites: 'ఇష్టమైనవి',
  favouriteRoutes: 'ఇష్టమైన రూట్లు',
  favouriteStops: 'ఇష్టమైన స్టాప్లు',
  addFavourite: 'ఇష్టమైనవిగా జోడించు',
  removeFavourite: 'ఇష్టమైనవి నుండి తొలగించు',
  noFavouritesYet: 'ఇష్టమైనవి ఇంకా లేవు',
  starToPin: 'లైవ్ సమయాలు పైభాగంలో చూడటానికి రూట్ లేదా స్టాప్‌ను స్టార్ చేయండి.',
  arrivalBoard: 'బస్సు రాక బోర్డు',
  nextBuses: 'తదుపరి 3 బస్సులు',
  next3Buses: 'తదుపరి 3 బస్సులు',
  noUpcomingBuses: 'ఈ స్టాప్‌లో ప్రస్తుతం తదుపరి బస్సులు లేవు.',
  noArrivals: 'ఈ స్టాప్‌లో ప్రస్తుతం తదుపరి బస్సులు లేవు.',
  minWalk: 'నిమి నడక',
  walkMin: 'నిమి నడక',
  usingGps: 'మీ ఫోన్ GPS ఉపయోగిస్తోంది',
  locating: 'వెతుకుతోంది...',
  locatingYou: 'మీ దగ్గరలోని విశాఖపట్నం బస్ స్టాప్‌లను వెతుకుతున్నాము...',
  pickLandmark: 'విశాఖపట్నం ప్రాంతాన్ని ఎంచుకోండి',
  useMyLocation: 'నా లొకేషన్ వాడు',
  locationDenied: 'లొకేషన్ అనుమతి నిలిపివేయబడింది.',
  locationDeniedTitle: 'లొకేషన్ అనుమతి అందుబాటులో లేదు',
  locationDeniedHint: 'దగ్గరలోని విశాఖపట్నం ప్రాంతాన్ని ఎంచుకోండి:',
  allowLocationTitle: 'లొకేషన్ అనుమతి ఇవ్వండి',
  allowLocationDesc: 'మీ దగ్గరలోని విశాఖపట్నం APSRTC బస్ స్టాప్‌లు మరియు నడక సమయాన్ని చూపించడానికి మీ GPS లొకేషన్ అనుమతి ఇవ్వండి.',
  allowLocationBtn: 'లొకేషన్ అనుమతి ఇవ్వు',
  waitingForPermission: 'బ్రౌజర్ లొకేషన్ అనుమతి కోసం వేచి ఉన్నాము...',
  enableInBrowserHint: 'బ్రౌజర్ సెట్టింగ్స్‌లో (అడ్రస్ బార్‌లోని లాక్/సెట్టింగ్స్ ఐకాన్) లొకేషన్ ఆన్ చేసి "మళ్ళీ ప్రయత్నించు" నొక్కండి — లేదా క్రింది ప్రాంతాన్ని ఎంచుకోండి.',
  tryAgain: 'మళ్ళీ ప్రయత్నించు',
  gpsActive: 'లైవ్ GPS ఆన్‌లో ఉంది',
  gpsTimeout: 'ప్రస్తుతం GPS సిగ్నల్ అందలేదు. మళ్ళీ ప్రయత్నించండి లేదా క్రింది ప్రాంతాన్ని ఎంచుకోండి.',
  outsideVizagHint: 'మీ GPS విశాఖపట్నం వెలుపల ఉంది — దగ్గరలోని వైజాగ్ స్టాప్‌లు చూపిస్తున్నాము లేదా ప్రాంతాన్ని ఎంచుకోండి:',
  chooseLandmark: 'ప్రాంతాన్ని ఎంచుకోండి',
  followBus: 'బస్సు ఫాలో',
  backToMap: 'మ్యాప్‌కు వెళ్ళు',
  towards: 'వైపు',
  routeFilter: 'రూట్ ఫిల్టర్',
  filterByRoute: 'రూట్ ఫిల్టర్',
  allRoutes: 'అన్ని రూట్లు',
  allVizag: 'అన్ని వైజాగ్',
  savedOnly: 'ఇష్టమైనవి',
  noBusesMatch: 'ఈ ఫిల్టర్‌కు సరిపోయే వైజాగ్ బస్సులు లేవు.',
  resetFilters: 'ఫిల్టర్లు రీసెట్ చేయండి',
  nextStop: 'తదుపరి స్టాప్',
  askAi: 'AI సహాయం',
  viewOnMap: 'మ్యాప్‌లో చూడు',
  darkMode: 'డార్క్ మోడ్',
  lightMode: 'లైట్ మోడ్',
  refresh: 'రిఫ్రెష్',
  vizagLiveBuses: 'వైజాగ్ బస్సులు',
  activeBuses: 'యాక్టివ్ బస్సులు',
  vizagRoutes: 'వైజాగ్ రూట్లు',
  vehicles: 'బస్సులు',
  stopAlertsArmed: 'స్టాప్ అలర్ట్లు',
  northbound: 'ఉత్తరం వైపు',
  eastbound: 'తూర్పు వైపు',
  southbound: 'దక్షిణం వైపు',
  westbound: 'పడమర వైపు',
  recenter: 'మధ్యకు తీసుకురా',
  report: 'రిపోర్ట్',
  arrivingNow: 'వస్తోంది',
  searchPlaceholder: 'రూట్ నం., బస్సు లేదా స్టాప్ వెతకండి...',
  close: 'మూసివేయి',
  searchTab: 'వెతకండి',
  mapTab: 'మ్యాప్',
  followTab: 'ఫాలో',
  routesTab: 'రూట్లు',
  alertsTab: 'అలర్ట్లు',
  estimatedFare: 'అంచనా ఛార్జీ',
  fareNote: 'అంచనా APSRTC సిటీ బస్సు ఛార్జీ',
  transferOption: '1-మారు బస్సు సూచన',
  noDirectRoute: 'ఈ స్టాప్‌లకు నేరుగా బస్సు లేదు',
  changeAt: 'ఇక్కడ మారండి:',
  thenTake: 'ఆ తర్వాత',
  stopsApprox: 'స్టాప్‌లు సుమారు',
  installApp: 'యాప్ ఇన్‌స్టాల్',
  installIosTitle: 'iPhone / iPad లో BUS_BRO ఇన్‌స్టాల్ చేయండి',
  installIosBody: 'Safari లో Share నొక్కి, Add to Home Screen ఎంచుకోండి.',
  offlineBanner: 'ఆఫ్‌లైన్ మోడ్ — సేవ్ అయిన వైజాగ్ స్టాప్‌లు & రూట్లు చూపిస్తున్నాము.',
  browserAlerts: 'బ్రౌజర్ పుష్ అలర్ట్లు',
  enableAlerts: 'అలర్ట్లు ఆన్ చేయి',
  alertsEnabled: 'పుష్ ఆన్',
  alertsBlocked: 'బ్రౌజర్‌లో బ్లాక్ చేయబడింది',
  alertsUnsupported: 'యాప్‌లో అలర్ట్లు మాత్రమే',
  soundChime: 'సౌండ్ అలర్ట్',
  vibrationAlert: 'వైబ్రేషన్',
  defaultLeadTime: 'అలర్ట్ సమయం',
  testAlert: 'అలర్ట్ ప్రివ్యూ',
  savedRouteWatches: 'సేవ్ చేసిన రూట్ అలర్ట్లు',
  savedRouteWatchesDesc: 'సేవ్ చేసిన ఏదైనా రూట్‌లో స్టాప్ మరియు సమయాన్ని ఎంచుకోండి. బస్సు దగ్గరకు రాగానే అలర్ట్ వస్తుంది.',
  noSavedRoutesYet: 'ఇంకా సేవ్ చేసిన రూట్లు లేవు',
  noSavedRoutesDesc: 'అలర్ట్లు పొందడానికి వెతకండి, లైవ్ మ్యాప్ లేదా రూట్ల నుండి రూట్‌ను సేవ్ చేయండి.',
  activeAdvisories: 'లైవ్ సర్వీస్ సమాచారం',
  noActiveAdvisories: 'వైజాగ్ రూట్లన్నీ సాధారణంగా నడుస్తున్నాయి.',
  publishAdvisory: 'అలర్ట్ పంపండి',
  dismissAlert: 'తీసివేయి',
  recentAlertsLog: 'ఇటీవలి అలర్ట్లు',
  routesAndStopsTitle: 'విశాఖపట్నం APSRTC రూట్లు & స్టాప్‌లు',
  routesAndStopsSubtitle: 'వైజాగ్ రూట్లు, అంచనా ఛార్జీలు చూడండి, స్టాప్‌లను స్టార్ చేయండి లేదా అలర్ట్లు సెట్ చేయండి.',
  routesSegment: 'రూట్లు',
  stopsSegment: 'స్టాప్‌లు',
  searchRoutesOrStops: 'రూట్ నం., ప్రాంతం లేదా స్టాప్ వెతకండి...',
  timetable: 'టైమ్‌టేబుల్',
  firstBus: 'మొదటి బస్సు',
  lastBus: 'చివరి బస్సు',
  frequency: 'ప్రతి',
  upcomingDepartures: 'ఈరోజు తదుపరి బస్సులు',
  walkDirections: 'నడక మార్గం',
  walkHead: 'దిశ',
  largeText: 'పెద్ద అక్షరాలు',
  standardText: 'సాధారణ అక్షరాలు',
  morningCommute: 'ఉదయం ప్రయాణ సూచన',
  eveningReturn: 'సాయంత్రం తిరుగు ప్రయాణం',
  exportCommutes: 'ఎగుమతి',
  importCommutes: 'దిగుమతి',
  syncedToCloud: 'సింక్ అయింది',
  crowdSeats: 'సీట్లు',
  crowdStanding: 'నిలబడి',
  crowdFull: 'నిండింది',
  changeRoute: 'రూట్ మార్చు',
  reportIncident: 'సమస్య రిపోర్ట్ చేయండి',
  recentSearches: 'ఇటీవలి సెర్చ్‌లు',
  clear: 'క్లియర్',
  mapStyle: 'మ్యాప్ శైలి',
  mapLayers: 'మ్యాప్ లేయర్లు & ట్రాకింగ్',
  fitCity: 'మొత్తం నగరం',
  quickAccess: 'త్వరిత లింకులు',
  pinMyLocation: 'నా ఖచ్చితమైన లొకేషన్ మ్యాప్‌లో పిన్ చేయి',
  readEtaTelugu: 'తెలుగులో వినండి',
  stopVoice: 'ఆపండి',
  voiceAlertsTelugu: 'తెలుగు వాయిస్ ETA',
  testVoiceTelugu: 'వాయిస్ పరీక్షించండి',
  voiceUnsupported: 'ఈ బ్రౌజర్‌లో వాయిస్ అందుబాటులో లేదు',
  compareTripCosts: 'బస్సు vs ఆటో vs క్యాబ్',
  passSavings: 'నెలవారీ పాస్ ఆదా',
  monthlyPass: 'సాధారణ పాస్',
  studentPass: 'స్టూడెంట్ పాస్',
  pinnedStops: 'పిన్ చేసిన ఇష్టమైన స్టాప్‌లు',
  fastest: 'వేగవంతం',
  cheapest: 'తక్కువ ఛార్జీ',
  onTime: 'సమయానికి',
  previewPath: 'మార్గం మ్యాప్',
  hidePath: 'మ్యాప్ మూసివేయి',
  voiceSearch: 'వాయిస్ సెర్చ్',
  listening: 'వింటున్నాము...',
  voiceSpeed: 'వాయిస్ వేగం',
  autoReadStop: 'స్టాప్ తెరిచినప్పుడు ETA చదువు',
  quietHours: 'నిశ్శబ్ద సమయాలు',
  weekdaysOnly: 'వారపు రోజులలో మాత్రమే',
  dataSaver: 'బ్యాటరీ / డేటా సేవర్',
  dashboard: 'డ్యాష్‌బోర్డ్',
  dashboardShort: 'డ్యాష్',
  dashboardTitle: 'విశాఖపట్నం ట్రాన్సిట్ డ్యాష్‌బోర్డ్',
  kpiActiveBuses: 'యాక్టివ్ బస్సులు',
  kpiAvgSpeed: 'సగటు వేగం',
  kpiRoutesActive: 'నడుస్తున్న రూట్లు',
  kpiAdvisories: 'సర్వీస్ అలర్ట్లు',
  corridorPerformance: 'లైవ్ రూట్ల పనితీరు',
  fleetSpeedDistribution: 'బస్సుల వేగ విభజన',
  yourCommuteHub: 'మీ ప్రయాణ హబ్',
  compareCorridors: 'రూట్ల పోలిక',
  exportCsv: 'CSV ఎగుమతి',
  customizeDashboard: 'అనుకూలీకరించు',
  bunchingDetected: 'బస్సులు ఒకే చోట చేరాయి',
  liveTrends: 'లైవ్ ఫ్లీట్ ట్రెండ్',
  wakeLockOn: 'స్క్రీన్ ఆన్',
  wakeLockOff: 'స్క్రీన్ మేల్కొని ఉంచు',
  safetyShare: 'భద్రత షేర్',
  qrCard: 'QR కార్డ్',
  printCard: 'ప్రింట్ కార్డ్',
  stopNotes: 'స్టాప్ గమనికలు',
  addNotePlaceholder: 'చిన్న సమాచారం రాయండి (ఉదా. స్టాప్ మారింది)...',
  postNote: 'పంపండి',
  startupTab: 'ప్రారంభ స్క్రీన్',
  refreshInterval: 'రిఫ్రెష్ సమయం',
  tagTraffic: 'ట్రాఫిక్ ఆలస్యం',
  tagAcOk: 'AC బాగుంది',
  tagAcOff: 'AC పనిచేయదు',
  tagBreakdown: 'బ్రేక్‌డౌన్',
  tagMissedStop: 'స్టాప్ ఆగలేదు',
  leaveNow: 'ఇప్పుడే బయలుదేరండి',
  walkNow: 'త్వరగా నడవండి',
  leaveInMin: 'బయలుదేరే సమయం',
  backupBus: 'మిస్ అయితే తదుపరి బస్సు',
  sunlightMode: 'సన్‌లైట్ మోడ్',
  quickJump: 'త్వరిత శోధన',
  commandSearchPlaceholder: 'ట్యాబ్‌లు, వైజాగ్ ప్రాంతాలు, రూట్లు, స్టాప్‌లు వెతకండి...',
  noQuickMatches: 'సరిపోయే అంశాలు లేవు.',
  hubsLabel: 'వైజాగ్ హబ్‌లు',
};

export function getStrings(lang: AppLanguage): TranslationStrings {
  return lang === 'te' ? TE : EN;
}

export function getDirectionLabel(
  heading: number,
  destination?: string,
  lang: AppLanguage = 'en'
): string {
  const t = getStrings(lang);
  const norm = ((heading % 360) + 360) % 360;
  const bound =
    norm >= 45 && norm < 135
      ? t.eastbound
      : norm >= 135 && norm < 225
        ? t.southbound
        : norm >= 225 && norm < 315
          ? t.westbound
          : t.northbound;
  const cleanDest = destination?.trim();
  if (!cleanDest) return bound;
  return lang === 'te' ? `${cleanDest} ${t.towards} · ${bound}` : `${t.towards} ${cleanDest} · ${bound}`;
}
