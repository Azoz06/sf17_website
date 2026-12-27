/**
 * SF17 quota core: max 4 participations per person, counted per TRACK CODE (catalog `tracks[].code`, e.g. AC, CB; 'S' for the special category).
 * Category and variant (e.g. CB writing/delivery) never enter the key, so the same track can't be taken twice.
 * Identity = HMAC-SHA256(nationalId, ID_PEPPER). Plain IDs are never stored. Index: system/quota/{hash}/axes/{trackCode} = requestNumber
 * Call quotaUpdate_ INSIDE withLock_ and merge its result into the single dbPatch_ that saves the record (atomic).
 */
var MAX_PARTICIPATIONS = 4;

function validNationalId_(id) {
  id = String(id || '');
  if (!/^[12]\d{9}$/.test(id)) return false;
  var sum = 0;
  for (var i = 0; i < 10; i++) {
    var d = Number(id.charAt(i));
    if (i % 2 === 0) { var t = d * 2; sum += t > 9 ? t - 9 : t; } else sum += d;
  }
  return sum % 10 === 0;
}

/** Pure. people[0] is the leader. existingOf(hash) -> { trackCode: requestNumber }. Returns a list of errors ([] = ok). */
function planQuota_(people, axisCode, existingOf) {
  var seen = {}, errors = [];
  people.forEach(function (p, i) {
    var who = i === 0 ? 'القائد' : 'العضو رقم ' + i;
    if (seen[p.hash]) { errors.push({ code: 'DUP_MEMBER', message: who + ': مكرر ضمن الفريق' }); return; }
    seen[p.hash] = true;
    var axes = existingOf(p.hash) || {};
    if (axes[axisCode]) errors.push({ code: 'DUP_AXIS', message: who + ': مسجل مسبقًا في هذا المحور' });
    else if (Object.keys(axes).length >= MAX_PARTICIPATIONS) errors.push({ code: 'LIMIT', message: who + ': استنفد الحد الأقصى (' + MAX_PARTICIPATIONS + ' مشاركات)' });
  });
  return errors;
}

function idHash_(id) {
  var pepper = PropertiesService.getScriptProperties().getProperty('ID_PEPPER');
  if (!pepper) throw new Error('ID_PEPPER is not set');
  return Utilities.computeHmacSha256Signature(String(id), pepper)
    .map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
}

/** people: [{nationalId}] leader first. Returns the multi-location update entries to merge into the registration patch. */
function quotaUpdate_(people, axisCode, number) {
  people = people.map(function (p, i) {
    if (!validNationalId_(p.nationalId)) throw invalid_((i === 0 ? 'القائد' : 'العضو رقم ' + i) + ': رقم الهوية غير صحيح');
    return { hash: idHash_(p.nationalId) };
  });
  var errors = planQuota_(people, axisCode, function (h) { return dbGet_('system/quota/' + h + '/axes'); });
  if (errors.length) throw fail_(errors[0].code, errors.map(function (e) { return e.message; }).join('، '));
  var update = {};
  people.forEach(function (p) { update['system/quota/' + p.hash + '/axes/' + axisCode] = number; });
  return update;
}
