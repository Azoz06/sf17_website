/**
 * SF17 registration backend (Google Apps Script, V8 runtime).
 *
 * Runs as the account that deploys it. No keys or secrets are stored in the web page:
 * Drive and Realtime Database are accessed with this script's own OAuth token.
 *
 * Database layout
 *   participations/{requestNumber}           registration record (admins only)
 *   system/counters/{trackCode}              last assigned sequence per code
 *   system/submissions/{submissionId}        idempotency index
 *   system/registrants/...                   one-registration-per-person index (e-mail hash, phone)
 *   system/uploads/{requestNumber}/{index}   Drive resumable session (secret)
 *
 * The request number is NEVER included in any response to a participant.
 */

var PREFIX = 'SF17-';
var DEFAULT_DB_URL = 'https://sf17-public-default-rtdb.firebaseio.com';
var ROOT_FOLDER_NAME = 'مرفقات طلبات تسجيل المشاركة للنسخه 17';
var FOLDER_MIME = 'application/vnd.google-apps.folder';
var DRIVE = 'https://www.googleapis.com/drive/v3/files';
var ALREADY_MESSAGE = 'لديك طلب مسجل مسبقاً. تم استلام مشاركتك، وهي حالياً قيد المراجعة';

// ───────────────────────── entry points ─────────────────────────

function doGet() {
  return json_({ ok: true, service: 'sf17-registration' });
}

function legacyDoPost_(e) {
  try {
    var body = JSON.parse(e.postData.contents);
    var routes = {
      check: check_, register: register_, status: status_, uploadStart: uploadStart_, chunk: chunk_,
      adminList: adminList_, adminRetry: adminRetry_
    };
    if (!Object.prototype.hasOwnProperty.call(routes, body.action)) throw fail_('BAD_REQUEST', 'طلب غير صالح');
    return json_(routes[body.action](body));
  } catch (ex) {
    if (ex && ex.publicCode) return json_({ ok: false, code: ex.publicCode, message: ex.message });
    // Details stay in the execution log: they may contain internal identifiers.
    console.error(ex && ex.stack ? ex.stack : String(ex));
    // Visible only to the script owner: Project Settings → Script properties.
    try {
      PropertiesService.getScriptProperties().setProperty('LAST_ERROR',
        (new Date().toISOString() + ' ' + (ex && ex.stack ? ex.stack : ex)).slice(0, 2000));
    } catch (e2) { console.error(e2); }
    return json_({ ok: false, code: 'SERVER', message: 'حدث خطأ مؤقت، يرجى المحاولة مرة أخرى' });
  }
}

/** Run once from the editor after setting script properties. Safe to run again. */
function setup() {
  var id = withLock_(function () { return rootFolderId_(); });
  shareRootWithAdmins_(id);
  var indexed = withLock_(backfillRegistrants_);
  console.log('Registrants indexed from existing records: ' + indexed);
  console.log('Setup complete. Main folder: https://drive.google.com/drive/folders/' + id);
}

// ───────────────────────── registration ─────────────────────────

/** Early duplicate check when the participant presses start. Read only; register_ still enforces the rule. */
function check_(body) {
  var r = { email: SF17.normalizeEmail(body.email), phone: String(body.phone || '') };
  // With a per-track rule the track is unknown at this point, so only register_ can decide.
  if (SF17.DUPLICATE_SCOPE !== 'all' || !SF17.isUniversityEmail(r.email) || !/^05\d{8}$/.test(r.phone)) return { ok: true, state: 'new' };
  var own = '';
  if (body.submissionId) {
    var entry = dbGet_('system/submissions/' + hex_(body.submissionId, 32));
    if (entry && entry.secretHash === sha256_(hex_(body.secret, 64))) own = entry.number;
  }
  var keys = registrantKeys_(r);
  for (var i = 0; i < keys.length; i++) {
    var number = dbGet_(keys[i]);
    var record = number && dbGet_('participations/' + number);
    if (!record) continue;
    if (record.uploadStatus !== 'incomplete') return { ok: true, state: 'registered' };
    // The owner of an unfinished registration may continue it.
    if (!(number === own && record.email === r.email && record.phone === r.phone)) return { ok: true, state: 'incomplete' };
  }
  return { ok: true, state: 'new' };
}

function register_(body) {
  var sid = hex_(body.submissionId, 32), secret = hex_(body.secret, 64);
  var clean = validateRegistration_(body.data || {}, body.files);
  var secretHash = sha256_(secret);
  var isNew = false;

  var number = withLock_(function () {
    var prior = dbGet_('system/submissions/' + sid);
    if (prior) {
      if (prior.secretHash !== secretHash) throw fail_('FORBIDDEN', 'تعذر التحقق من الطلب');
      var mine = dbGet_('participations/' + prior.number);
      if (mine) { // a retry of this same submission
        checkResume_(mine, clean.record);
        return prior.number;
      }
    }
    var keys = registrantKeys_(clean.record);
    for (var i = 0; i < keys.length; i++) {
      var other = dbGet_(keys[i]);
      var existing = other && dbGet_('participations/' + other);
      if (!existing) continue; // never registered, or the record was deleted
      if (existing.uploadStatus === 'incomplete') {
        throw fail_('INCOMPLETE', 'أنت مسجل مسبقًا لكن مرفقاتك لم تكتمل. أكمل من نفس الجهاز والمتصفح، أو تواصل مع إدارة الملتقى');
      }
      throw fail_('ALREADY', ALREADY_MESSAGE);
    }

    var now = Date.now();
    var code = clean.record.trackCode;
    var props = PropertiesService.getScriptProperties();
    // Highest of database and script property, so a reset of either one never reuses a number.
    var seq = Math.max(Number(dbGet_('system/counters/' + code)) || 0, Number(props.getProperty('COUNTER_' + code)) || 0) + 1;
    var num = formatNumber_(code, seq);
    while (dbGet_('participations/' + num + '/requestNumber')) num = formatNumber_(code, ++seq);

    var record = Object.assign({}, clean.record, {
      requestId: num, // kept for compatibility with existing dashboards
      requestNumber: num,
      registrationSequence: seq,
      createdAt: now,
      status: 'جديد',
      uploadStatus: clean.files.length ? 'incomplete' : 'complete',
      sheetsSynced: false,
      attachments: clean.files.map(function (f) {
        return Object.assign({}, f, {
          requestNumber: num, categoryCode: clean.record.categoryCode, trackCode: code,
          status: 'pending', url: '', fileId: ''
        });
      })
    });

    // One multi-location update: counter, record and indexes are saved together or not at all.
    var update = {};
    update['system/counters/' + code] = seq;
    update['system/submissions/' + sid] = { secretHash: secretHash, number: num, createdAt: now };
    keys.forEach(function (key) { update[key] = num; });
    Object.assign(update, quotaUpdate_(clean.members, code, num));
    update['participations/' + num] = record;
    dbPatch_('', update);
    props.setProperty('COUNTER_' + code, String(seq));
    isNew = true;
    return num;
  });

  // The registration is saved from here on. A Drive outage must not fail it.
  try { ensureFolder_(number); } catch (ex) { noteDriveError_(number, ex); }
  var record = readRecord_(number);
  if (isNew) { try { postRegister_(number); } catch (ex) { console.error(ex); } }
  if (isNew && !record.attachments.length) syncSheets_(number);
  return publicState_(record);
}

/** A retry may only continue the saved registration: same person, same selection. */
function checkResume_(saved, next) {
  if (saved.uploadStatus === 'complete') {
    if (saved.email !== next.email || saved.phone !== next.phone) throw fail_('ALREADY', ALREADY_MESSAGE);
    return;
  }
  if (saved.email !== next.email || saved.phone !== next.phone) {
    throw fail_('CONFLICT', 'طلبك المحفوظ مسجل ببريد أو جوال مختلف. أدخل نفس البيانات لإكمال الرفع');
  }
  var same = ['trackCode', 'variant', 'participationStage', 'submitter'].every(function (k) { return saved[k] === next[k]; });
  if (!same) {
    throw fail_('CONFLICT', 'سبق حفظ طلبك في «' + saved.trackName + (saved.variantName ? ' - ' + saved.variantName : '') +
      '». اختر نفس المسار ونوع المشاركة لإكمال رفع المرفقات');
  }
}

/** Database paths that identify one registrant, by e-mail and by phone. */
function registrantKeysLegacy_(r) {
  var base = 'system/registrants/' + (SF17.DUPLICATE_SCOPE === 'track' ? r.trackCode : 'all') + '/';
  var keys = [];
  if (r.email) keys.push(base + 'email/' + sha256_(SF17.normalizeEmail(r.email)));
  if (/^05\d{8}$/.test(r.phone)) keys.push(base + 'phone/' + r.phone);
  return keys;
}

/** Indexes records saved before this check existed. Unfinished drafts are skipped. */
function backfillRegistrants_() {
  var all = dbGet_('participations') || {}, update = {}, count = 0;
  Object.keys(all).forEach(function (id) {
    var r = all[id];
    if (!r || r.status === 'قيد الرفع') return;
    registrantKeys_(r).forEach(function (key) { update[key] = id; });
    count++;
  });
  if (count && Object.keys(update).length) dbPatch_('', update);
  return count;
}

function formatNumber_(code, seq) {
  return PREFIX + code + ('000' + seq).slice(-Math.max(3, String(seq).length));
}

function validateRegistration_(d, files) {
  function text(v, max, message, min) {
    v = typeof v === 'string' ? v.trim() : '';
    if (v.length < (min === undefined ? 2 : min) || v.length > max) throw invalid_(message);
    return v;
  }
  function oneOf(v, list, message) {
    if (list.indexOf(v) < 0) throw invalid_(message);
    return v;
  }
  var H = SF17.HEARD, r = {};

  r.nameAr = text(d.nameAr, 120, 'يرجى إدخال الاسم رباعيًا بالعربية');
  if (!/^[؀-ۿ\s]+$/.test(r.nameAr) || r.nameAr.split(/\s+/).length < 4) throw invalid_('يرجى إدخال الاسم رباعيًا بالعربية');
  r.nameEn = text(d.nameEn, 120, 'يرجى إدخال الاسم رباعيًا بالإنجليزية');
  if (!/^[A-Za-z\s'’-]+$/.test(r.nameEn) || r.nameEn.split(/\s+/).length < 4) throw invalid_('يرجى إدخال الاسم رباعيًا بالإنجليزية');
  r.phone = text(d.phone, 10, 'رقم الجوال غير صحيح');
  if (!/^05\d{8}$/.test(r.phone)) throw invalid_('رقم الجوال غير صحيح');
  r.email = SF17.normalizeEmail(text(d.email, 90, 'يرجى إدخال البريد الإلكتروني الجامعي'));
  if (!SF17.isUniversityEmail(r.email)) throw invalid_('يرجى إدخال بريد جامعي ينتهي بـ @ksu.edu.sa أو @student.ksu.edu.sa');
  r.disability = oneOf(d.disability, ['نعم', 'لا'], 'يرجى تحديد الإجابة');
  r.disabilityDetails = r.disability === 'نعم' ? text(d.disabilityDetails, 2000, 'يرجى ذكر التسهيلات المطلوبة') : '';
  r.stage = text(d.stage, 100, 'يرجى اختيار المرحلة الدراسية');
  r.college = text(d.college, 150, 'يرجى اختيار الكلية');
  r.level = text(d.level, 100, 'يرجى اختيار المستوى الدراسي');
  r.submitter = oneOf(d.submitter, [SF17.SINGLE_VALUE, SF17.GROUP_VALUE], 'يرجى تحديد نوع المشاركة');
  var group = r.submitter === SF17.GROUP_VALUE;
  r.participantsCount = group ? Number(d.participantsCount) : 1;
  if (group && !(Math.floor(r.participantsCount) === r.participantsCount && r.participantsCount >= 2 && r.participantsCount <= 50)) {
    throw invalid_('يرجى إدخال عدد المشاركين (2 فأكثر)');
  }

  var sel = SF17.resolveSelection(d.axis, d.track, d.variant, d.participationStage);
  if (sel.error) throw invalid_(sel.error);
  r.axis = r.categoryName = sel.category.name;
  r.track = sel.track ? sel.track.name : '';
  r.trackName = sel.trackName;
  r.categoryCode = sel.categoryCode;
  r.trackCode = sel.trackCode;
  r.participationStage = sel.stage;
  r.variant = sel.variant ? sel.variant.id : '';
  r.variantName = sel.variant ? sel.variant.name : '';

  r.aiUsed = oneOf(d.aiUsed, ['نعم', 'لا'], 'يرجى تحديد الإجابة');
  r.aiDetails = r.aiUsed === 'نعم' ? text(d.aiDetails, 2000, 'يرجى ذكر مكان استخدام الذكاء الاصطناعي') : '';

  r.heard = oneOf(d.heard, Object.keys(H).map(function (k) { return H[k]; }), 'يرجى تحديد الإجابة');
  r.heardDetails = ''; r.heardCollege = ''; r.heardCollegeCode = ''; r.heardClubName = '';
  var details = d.heardDetails;
  if (r.heard === H.faculty) {
    details = details || {};
    r.heardDetails = {
      name: text(details.name, 150, 'يرجى إدخال اسم عضو هيئة التدريس'),
      college: text(details.college, 150, 'يرجى إدخال الكلية'),
      department: text(details.department, 150, 'يرجى إدخال القسم')
    };
  } else if (r.heard === H.campaign) {
    var college = SF17.byProp(SF17.CAMPAIGN_COLLEGES, 'code', d.heardCollegeCode);
    if (!college) throw invalid_('يرجى اختيار الكلية');
    r.heardCollegeCode = college.code;
    r.heardCollege = r.heardDetails = college.name;
  } else if (r.heard === H.club) {
    r.heardClubName = r.heardDetails = text(d.heardClubName, 150, 'يرجى إدخال اسم النادي أو المبادرة الطلابية');
  } else if (r.heard === H.other) {
    r.heardDetails = text(details, 300, 'يرجى ذكر المصدر');
  }

  if (d.dataConsent !== true || d.ackTerms !== true || d.ackAccuracy !== true) throw invalid_('يجب الموافقة على جميع الإقرارات');
  r.dataConsent = r.ackTerms = r.ackAccuracy = true;

  // Files: only the fields that belong to this selection, each required.
  var expected = (group ? [SF17.PARTICIPANTS_FIELD] : []).concat(sel.fields);
  files = Array.isArray(files) ? files : [];
  var out = [];
  expected.forEach(function (field) {
    var mine = files.filter(function (f) { return f && f.field === field.key; });
    if (!mine.length) throw invalid_(field.error);
    if (mine.length > (field.multiple ? SF17.MAX_FILES_PER_FIELD : 1)) throw invalid_('عدد الملفات أكبر من المسموح');
    mine.forEach(function (f, i) {
      var meta = cleanFileMeta_(field, f);
      meta.name = fileName_(r, field, mine.length > 1 ? i + 1 : 0, meta.originalName);
      out.push(meta);
    });
  });
  if (out.length !== files.length) throw invalid_('توجد ملفات لا تتبع اختيارك الحالي');
  return { record: r, files: out, members: collectMembers_(d) };
}

function cleanFileMeta_(field, f) {
  var meta = {
    field: field.key, attachmentType: field.title,
    originalName: String(f.name || '').slice(-180),
    mimeType: String(f.type || '').slice(0, 120),
    size: Number(f.size)
  };
  var error = SF17.validateFile(field, { name: meta.originalName, type: meta.mimeType, size: meta.size });
  if (error) throw invalid_(error);
  var ext = SF17.extensionOf(meta.originalName);
  meta.mimeType = (SF17.MIME[ext] || [])[0] || 'application/octet-stream';
  return meta;
}

/** "<track> - <variant> - <attachment type> (n).ext" — never contains a participant name. */
function fileName_(r, field, n, originalName) {
  var parts = [r.trackName];
  if (r.variantName) parts.push(r.variantName);
  parts.push(field.title);
  var ext = (String(originalName).match(/\.[A-Za-z0-9]+$/) || [''])[0];
  return parts.join(' - ') + (n ? ' (' + n + ')' : '') + ext;
}

// ───────────────────────── uploads ─────────────────────────

/** Participants prove ownership with submissionId + secret; admins with an ID token. */
function authorize_(body) {
  if (body.idToken) {
    requireAdmin_(body.idToken);
    return { number: validNumber_(body.requestNumber), admin: true };
  }
  var sid = hex_(body.submissionId, 32), secret = hex_(body.secret, 64);
  var entry = dbGet_('system/submissions/' + sid);
  if (!entry) throw fail_('NOT_FOUND', 'لم يتم العثور على الطلب');
  if (entry.secretHash !== sha256_(secret)) throw fail_('FORBIDDEN', 'تعذر التحقق من الطلب');
  return { number: entry.number, admin: false };
}

function status_(body) {
  return publicState_(readRecord_(authorize_(body).number));
}

function publicState_(record) {
  return {
    ok: true,
    complete: record.uploadStatus === 'complete',
    files: record.attachments.map(function (a, i) {
      var field = fieldOf_(record, a.field);
      return { index: i, field: a.field, label: a.attachmentType, originalName: a.originalName, size: a.size, accept: field ? field.accept : [], done: a.status === 'uploaded' };
    })
  };
}

function fieldOf_(record, key) {
  if (key === SF17.PARTICIPANTS_FIELD.key) return SF17.PARTICIPANTS_FIELD;
  var fields = SF17.resolveSelection(record.axis, record.track, record.variant, record.participationStage).fields;
  return SF17.byProp(fields, 'key', key);
}

function attachment_(record, index) {
  var a = record.attachments[index];
  if (typeof index !== 'number' || !a) throw fail_('BAD_REQUEST', 'طلب غير صالح');
  return a;
}

/** Creates or resumes the upload of one attachment and returns the byte offset to continue from. */
function uploadStart_(body) {
  var who = authorize_(body), number = who.number, index = body.index;
  var a = attachment_(readRecord_(number), index);
  if (a.status === 'uploaded') return { ok: true, done: true };
  var path = 'participations/' + number + '/attachments/' + index;
  try {
    var folderId = ensureFolder_(number);
    return withLock_(function () {
      var record = readRecord_(number);
      a = attachment_(record, index);
      if (a.status === 'uploaded') return { ok: true, done: true };
      var sessionPath = 'system/uploads/' + number + '/' + index;
      var session = dbGet_(sessionPath);

      // The file may already be in Drive if the database update failed earlier.
      var existing = findUploaded_(folderId, number, index);
      if (existing) { markUploaded_(number, index, existing); return { ok: true, done: true }; }

      // A replacement file (after a rejected or failed upload) restarts the session.
      var f = body.file;
      if (f && (String(f.name).slice(-180) !== a.originalName || Number(f.size) !== a.size)) {
        var field = fieldOf_(record, a.field);
        if (!field) throw fail_('BAD_REQUEST', 'طلب غير صالح');
        var meta = cleanFileMeta_(field, f);
        var n = (a.name.match(/\((\d+)\)\.[A-Za-z0-9]+$/) || [])[1];
        meta.name = fileName_(record, field, Number(n) || 0, meta.originalName);
        dbPatch_(path, meta);
        a = Object.assign(a, meta);
        session = null;
      }

      if (session) {
        var state = driveSessionState_(session.url, a.size);
        if (state.file) { markUploaded_(number, index, state.file); return { ok: true, done: true }; }
        if (!state.expired) return { ok: true, offset: state.offset };
      }
      var res = driveFetch_('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,size,webViewLink', {
        method: 'post', contentType: 'application/json; charset=UTF-8',
        headers: { 'X-Upload-Content-Type': a.mimeType, 'X-Upload-Content-Length': String(a.size) },
        payload: JSON.stringify({ name: a.name, parents: [folderId], appProperties: { sf17Key: number + ':' + index } })
      });
      var url = header_(res, 'location');
      if (res.getResponseCode() !== 200 || !url) throw new Error('Upload session failed: ' + res.getResponseCode() + ' ' + res.getContentText());
      dbPut_(sessionPath, { url: url });
      dbPatch_(path, { status: 'uploading', lastError: null });
      return { ok: true, offset: 0 };
    });
  } catch (ex) {
    if (ex.publicCode) throw ex;
    markFailed_(number, index, ex);
    throw fail_('UPLOAD', 'تعذر رفع الملف حالياً، يرجى إعادة المحاولة');
  }
}

function chunk_(body) {
  var number = authorize_(body).number, index = body.index;
  var a = attachment_(readRecord_(number), index);
  if (a.status === 'uploaded') return { ok: true, done: true };
  var sessionPath = 'system/uploads/' + number + '/' + index;
  var session = dbGet_(sessionPath);
  if (!session) return { ok: true, restart: true };
  try {
    var bytes = Utilities.base64Decode(String(body.data || ''));
    var offset = body.offset, end = offset + bytes.length;
    var last = end === a.size;
    if (!(offset >= 0) || !bytes.length || bytes.length > SF17.CHUNK_BYTES || end > a.size || (!last && bytes.length % 262144 !== 0)) {
      throw fail_('BAD_REQUEST', 'طلب غير صالح');
    }
    if (offset === 0 && !signatureMatches_(SF17.extensionOf(a.originalName), bytes)) {
      dbPut_(sessionPath, null);
      markFailed_(number, index, 'File content does not match its extension');
      throw fail_('BAD_FILE', 'محتوى الملف لا يطابق صيغته، يرجى اختيار ملف صحيح');
    }
    var res = driveFetch_(session.url, {
      method: 'put', contentType: a.mimeType, payload: bytes,
      headers: { 'Content-Range': 'bytes ' + offset + '-' + (end - 1) + '/' + a.size }
    });
    var code = res.getResponseCode();
    if (code === 308) return { ok: true, offset: rangeEnd_(res) };
    if (code === 200 || code === 201) {
      var file = JSON.parse(res.getContentText());
      if (file.size !== undefined && Number(file.size) !== a.size) throw new Error('Size mismatch after upload');
      markUploaded_(number, index, file);
      return { ok: true, done: true };
    }
    if (code === 404 || code === 410) { dbPut_(sessionPath, null); return { ok: true, restart: true }; }
    throw new Error('Chunk failed: ' + code + ' ' + res.getContentText());
  } catch (ex) {
    if (ex.publicCode) throw ex;
    markFailed_(number, index, ex);
    throw fail_('UPLOAD', 'تعذر رفع الملف حالياً، يرجى إعادة المحاولة');
  }
}

/** Called only after Drive confirms the file exists. */
function markUploaded_(number, index, file) {
  dbPatch_('participations/' + number + '/attachments/' + index, {
    status: 'uploaded', fileId: file.id,
    url: file.webViewLink || 'https://drive.google.com/file/d/' + file.id + '/view',
    downloadUrl: 'https://drive.google.com/uc?export=download&id=' + file.id,
    uploadedAt: Date.now(), lastError: null
  });
  dbPut_('system/uploads/' + number + '/' + index, null);
  var record = readRecord_(number);
  if (record.attachments.every(function (a) { return a.status === 'uploaded'; })) {
    dbPatch_('participations/' + number, { uploadStatus: 'complete', driveError: null });
    syncSheets_(number);
  }
}

function markFailed_(number, index, error) {
  console.error('Upload failed ' + number + '#' + index + ': ' + error);
  try {
    var path = 'participations/' + number + '/attachments/' + index;
    if (dbGet_(path + '/status') !== 'uploaded') {
      dbPatch_(path, { status: 'failed', lastError: String(error).slice(0, 500) });
    }
  } catch (ex) { console.error('Could not record failure: ' + ex); }
}

function signatureMatches_(ext, bytes) {
  var head = '';
  for (var i = 0; i < Math.min(bytes.length, 12); i++) head += ('0' + (bytes[i] & 255).toString(16)).slice(-2);
  function starts(h) { return head.indexOf(h) === 0; }
  var ole = 'd0cf11e0', zip = '504b';
  switch (ext) {
    case 'pdf': return starts('25504446');
    case 'png': return starts('89504e470d0a1a0a');
    case 'jpg': case 'jpeg': return starts('ffd8ff');
    case 'doc': case 'xls': case 'ppt': return starts(ole);
    case 'docx': case 'xlsx': case 'pptx': return starts(zip);
    case 'mp4': case 'm4v': case 'mov': return /^(66747970|6d6f6f76|6d646174|77696465|66726565|736b6970)/.test(head.slice(8));
    case 'avi': return starts('52494646');
    case 'mkv': case 'webm': return starts('1a45dfa3');
    case 'wmv': return starts('3026b275');
    case 'csv': return head.indexOf('00') !== 0;
    default: return false;
  }
}

// ───────────────────────── Drive ─────────────────────────

function driveFetch_(url, options) {
  options = options || {};
  options.headers = Object.assign({ Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, options.headers || {});
  options.muteHttpExceptions = true;
  options.followRedirects = false; // 308 means "resume incomplete" for uploads
  return UrlFetchApp.fetch(url, options);
}

function driveJson_(url, options) {
  var res = driveFetch_(url, options);
  var code = res.getResponseCode();
  if (code < 200 || code > 299) throw new Error('Drive ' + code + ': ' + res.getContentText());
  return JSON.parse(res.getContentText() || '{}');
}

function driveFind_(q) {
  return driveJson_(DRIVE + '?pageSize=10&orderBy=createdTime&fields=' + encodeURIComponent('files(id,name,size,webViewLink)') +
    '&q=' + encodeURIComponent(q)).files || [];
}

function driveCreateFolder_(metadata) {
  return driveJson_(DRIVE + '?fields=id', {
    method: 'post', contentType: 'application/json; charset=UTF-8',
    payload: JSON.stringify(Object.assign({ mimeType: FOLDER_MIME }, metadata))
  });
}

/** Must be called while holding the script lock. Creates the main folder only once. */
function rootFolderId_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('DRIVE_ROOT_FOLDER_ID');
  if (id) {
    // Never silently create a second main folder if the stored one is deleted or trashed.
    if (driveJson_(DRIVE + '/' + id + '?fields=id,trashed').trashed) throw new Error('Main Drive folder is in the trash. Restore it.');
    return id;
  }
  var found = driveFind_("appProperties has { key='sf17Key' and value='root' } and trashed=false");
  id = found.length ? found[0].id : driveCreateFolder_({ name: ROOT_FOLDER_NAME, appProperties: { sf17Key: 'root' } }).id;
  props.setProperty('DRIVE_ROOT_FOLDER_ID', id);
  return id;
}

/** Returns the registration folder, creating it once. */
function ensureFolder_(number) {
  var known = dbGet_('participations/' + number + '/driveFolderId');
  if (known) return known;
  return withLock_(function () {
    var id = dbGet_('participations/' + number + '/driveFolderId');
    if (id) return id;
    var rootId = rootFolderId_();
    var found = driveFind_("'" + rootId + "' in parents and appProperties has { key='sf17Key' and value='" + number + "' } and trashed=false");
    id = found.length ? found[0].id : driveCreateFolder_({ name: number, parents: [rootId], appProperties: { sf17Key: number } }).id;
    dbPatch_('participations/' + number, {
      driveFolderId: id, driveFolderUrl: 'https://drive.google.com/drive/folders/' + id, driveError: null
    });
    return id;
  });
}

function findUploaded_(folderId, number, index) {
  return driveFind_("'" + folderId + "' in parents and appProperties has { key='sf17Key' and value='" + number + ':' + index + "' } and trashed=false")[0] || null;
}

function driveSessionState_(url, size) {
  var res = driveFetch_(url, { method: 'put', headers: { 'Content-Range': 'bytes */' + size } });
  var code = res.getResponseCode();
  if (code === 308) return { offset: rangeEnd_(res) };
  if (code === 200 || code === 201) return { file: JSON.parse(res.getContentText()) };
  if (code >= 400 && code < 500) return { expired: true };
  throw new Error('Session status failed: ' + code);
}

function header_(res, name) {
  var all = res.getAllHeaders();
  for (var key in all) if (key.toLowerCase() === name) return all[key];
  return '';
}

function rangeEnd_(res) {
  var m = String(header_(res, 'range')).match(/-(\d+)$/);
  return m ? Number(m[1]) + 1 : 0;
}

function noteDriveError_(number, ex) {
  console.error('Drive error ' + number + ': ' + ex);
  try { dbPatch_('participations/' + number, { driveError: String(ex).slice(0, 500) }); }
  catch (e) { console.error(e); }
}

function shareRootWithAdmins_(rootId) {
  list_('ADMIN_EMAILS').forEach(function (email) {
    var res = driveFetch_(DRIVE + '/' + rootId + '/permissions?sendNotificationEmail=false', {
      method: 'post', contentType: 'application/json',
      payload: JSON.stringify({ type: 'user', role: 'writer', emailAddress: email })
    });
    if (res.getResponseCode() > 299) console.warn('Could not share with ' + email + ': ' + res.getContentText());
  });
}

// ───────────────────────── admin ─────────────────────────

function requireAdmin_(idToken) {
  var key = PropertiesService.getScriptProperties().getProperty('FIREBASE_API_KEY');
  if (!key) throw fail_('FORBIDDEN', 'لم يتم ضبط صلاحيات الإدارة');
  var res = UrlFetchApp.fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + encodeURIComponent(key), {
    method: 'post', contentType: 'application/json', payload: JSON.stringify({ idToken: String(idToken) }), muteHttpExceptions: true
  });
  var user = res.getResponseCode() === 200 ? (JSON.parse(res.getContentText()).users || [])[0] : null;
  if (!user || user.disabled || list_('ADMIN_UIDS').indexOf(user.localId) < 0) throw fail_('FORBIDDEN', 'ليست لديك صلاحية الوصول');
}

function adminList_(body) {
  requireAdmin_(body.idToken);
  var all = dbGet_('participations') || {};
  return {
    ok: true,
    sheetsEnabled: !!PropertiesService.getScriptProperties().getProperty('SHEETS_WEBAPP_URL'),
    records: Object.keys(all).map(function (k) {
      var r = all[k];
      r.requestNumber = r.requestNumber || r.requestId || k;
      r.attachments = toArray_(r.attachments);
      return r;
    }).sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); })
  };
}

/** Recreates a missing folder, reconciles upload states with Drive and retries the Sheets sync. */
function adminRetry_(body) {
  requireAdmin_(body.idToken);
  var number = validNumber_(body.requestNumber);
  readRecord_(number);
  var folderId = ensureFolder_(number);
  readRecord_(number).attachments.forEach(function (a, i) {
    if (a.status === 'uploaded') return;
    var file = findUploaded_(folderId, number, i);
    if (!file) {
      var session = dbGet_('system/uploads/' + number + '/' + i);
      if (session) file = driveSessionState_(session.url, a.size).file;
    }
    if (file) markUploaded_(number, i, file);
  });
  var record = readRecord_(number);
  if (!record.attachments.length || record.uploadStatus === 'complete') {
    dbPatch_('participations/' + number, { uploadStatus: 'complete', driveError: null });
    syncSheets_(number);
  }
  return { ok: true, record: readRecord_(number) };
}

// ───────────────────────── Google Sheets (existing web app) ─────────────────────────

/** Sends the record once to the existing Sheets web app, if SHEETS_WEBAPP_URL is set. */
function syncSheets_(number) {
  var url = PropertiesService.getScriptProperties().getProperty('SHEETS_WEBAPP_URL');
  if (!url) return;
  try {
    var record = readRecord_(number);
    if (record.sheetsSynced) return;
    var res = UrlFetchApp.fetch(url, {
      method: 'post', muteHttpExceptions: true,
      payload: { data: JSON.stringify(record, function (k, v) {
        return typeof v === 'string' && /^[=+\-@]/.test(v) ? "'" + v : v; // no spreadsheet formulas
      }) }
    });
    if (res.getResponseCode() < 300) dbPatch_('participations/' + number, { sheetsSynced: true });
  } catch (ex) { console.warn('Sheets sync failed (registration is saved): ' + ex); }
}

// ───────────────────────── Realtime Database (REST) ─────────────────────────

function db_(method, path, value) {
  var base = PropertiesService.getScriptProperties().getProperty('FIREBASE_DB_URL') || DEFAULT_DB_URL;
  var options = { method: method, headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true };
  if (value !== undefined) { options.contentType = 'application/json; charset=UTF-8'; options.payload = JSON.stringify(value); }
  var url = base.replace(/\/$/, '') + '/' + path.split('/').map(encodeURIComponent).join('/') + '.json';
  var res = UrlFetchApp.fetch(url, options);
  if (res.getResponseCode() !== 200) throw new Error('Database ' + method + ' ' + res.getResponseCode() + ': ' + res.getContentText());
  return JSON.parse(res.getContentText());
}
function dbGet_(path) { return db_('get', path); }
function dbPut_(path, value) { return db_('put', path, value); }
function dbPatch_(path, value) { return db_('patch', path, value); }

function readRecord_(number) {
  var r = dbGet_('participations/' + number);
  if (!r) throw fail_('NOT_FOUND', 'لم يتم العثور على الطلب');
  r.attachments = toArray_(r.attachments);
  return r;
}

// ───────────────────────── helpers ─────────────────────────

function toArray_(v) {
  if (!v) return [];
  return Array.isArray(v) ? v : Object.keys(v).sort(function (a, b) { return a - b; }).map(function (k) { return v[k]; });
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw fail_('BUSY', 'الخدمة مشغولة، يرجى المحاولة بعد لحظات');
  try { return fn(); } finally { lock.releaseLock(); }
}

function list_(name) {
  return String(PropertiesService.getScriptProperties().getProperty(name) || '')
    .split(',').map(function (s) { return s.trim(); }).filter(String);
}

function validNumber_(n) {
  if (!/^SF17-(?:[A-C][A-Z]|S)\d{3,}$/.test(String(n))) throw fail_('BAD_REQUEST', 'رقم طلب غير صالح');
  return n;
}

function hex_(v, length) {
  if (typeof v !== 'string' || v.length !== length || !/^[0-9a-f]+$/.test(v)) throw fail_('BAD_REQUEST', 'طلب غير صالح');
  return v;
}

function sha256_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8)
    .map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
}

function fail_(code, message) { var e = new Error(message); e.publicCode = code; return e; }
function invalid_(message) { return fail_('INVALID', message); }
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }