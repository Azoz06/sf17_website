/** Run from the editor to find which step fails. Writes and then removes one test value. */
function diagnose() {
  var steps = [
    ['Catalog.gs', function () { return SF17.CATEGORIES.length + ' categories'; }],
    ['Database read', function () { dbGet_('system/counters'); }],
    ['Database write', function () { dbPatch_('', { 'system/diagnose': Date.now() }); dbPut_('system/diagnose', null); }],
    ['Drive main folder', function () { return withLock_(function () { return rootFolderId_(); }); }]
  ];
  steps.forEach(function (s) {
    try { console.log('OK    ' + s[0] + ' ' + (s[1]() || '')); }
    catch (ex) { console.log('FAIL  ' + s[0] + ' -> ' + ex); }
  });
}