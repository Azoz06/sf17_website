/** Review workflow, assignment, audit log, mail and the hooks that wire Quota/Accounts into the registration backend. */
var FLOW = { 'Submitted': ['Under Review'], 'Under Review': ['Requires Modification', 'Approved', 'Rejected'], 'Requires Modification': ['Resubmitted'], 'Resubmitted': ['Under Review'], 'Approved': [], 'Rejected': [] };
var APP_URL_PROP = 'APP_BASE_URL';

function canTransition_(actor, from, to) { // actor: 'owner' | 'staff'
  if ((FLOW[from] || []).indexOf(to) < 0) return false;
  return to === 'Resubmitted' ? actor === 'owner' : actor === 'staff';
}
/** Pure: reviewers {uid:{active,tracks[]}}, loads {uid:n}. Least loaded active reviewer whose tracks include the track (empty = any). */
function pickReviewer_(reviewers, loads, trackCode) {
  var best = null;
  Object.keys(reviewers || {}).forEach(function (uid) {
    var r = reviewers[uid]; if (!r || r.active === false) return;
    var t = r.tracks || []; if (t.length && t.indexOf(trackCode) < 0) return;
    var l = loads[uid] || 0; if (best === null || l < best.l || (l === best.l && uid < best.uid)) best = { uid: uid, l: l };
  });
  return best ? best.uid : null;
}
function collectMembers_(d) {
  var list = [{ nationalId: d.nationalId }];
  if (d.submitter === SF17.GROUP_VALUE) {
    var m = Array.isArray(d.members) ? d.members : [];
    if (m.length !== Number(d.participantsCount) - 1 || m.length > 49) throw invalid_('عدد الأعضاء لا يطابق عدد المشاركين');
    m.forEach(function (x) { list.push({ nationalId: x && x.nationalId }); });
  }
  return list;
}
/** Overrides the old one-registration-per-person index: the quota index (Quota.gs) replaces it. */
function registrantKeys_(r) { return []; }

function audit_(c, type, data) { try { dbPut_('system/audit/' + Date.now() + '_' + Utilities.getUuid().slice(0, 6), { by: c ? c.uid : 'system', role: c ? c.role : 'system', type: type, data: data || {} }); } catch (e) { console.error(e); } }

function tpl_(title, body, url, linkText) {
  return '<div dir="rtl" style="font-family:Tahoma,Arial;background:#f4f7fb;padding:24px"><div style="max-width:560px;margin:auto;background:#fff;border-radius:16px;overflow:hidden"><div style="background:linear-gradient(135deg,#002670,#0084BD);color:#fff;padding:18px 22px;font-weight:700">الملتقى العلمي 17</div><div style="padding:22px;color:#0f172a;line-height:1.9"><h2 style="color:#002670;margin-top:0">' + title + '</h2><p>' + body + '</p>' + (url ? '<p><a href="' + url + '" style="display:inline-block;background:#0084BD;color:#fff;padding:10px 20px;border-radius:10px;text-decoration:none">' + linkText + '</a></p>' : '') + '</div></div></div>';
}
function esc_(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
/** One mail per key; a failed send never affects the registration. National IDs and passwords are never included. */
function mail_(key, to, subject, title, body, url, linkText) {
  var path = 'system/mail/' + sha256_(key);
  try {
    if (dbGet_(path)) return;
    MailApp.sendEmail({ to: to, subject: subject, name: 'الملتقى العلمي 17', htmlBody: tpl_(esc_(title), body, url, linkText) });
    dbPut_(path, { at: Date.now(), ok: true, subject: subject });
  } catch (e) { console.error('mail failed: ' + e); try { dbPut_(path.replace('mail/', 'mailFailed/'), { at: Date.now(), error: String(e).slice(0, 200) }); } catch (e2) {} }
}
function link_(hash) { return (prop_(APP_URL_PROP) || '').replace(/\/$/, '') + '/index-dashboard.html' + (hash || ''); }
function label_(r) { return esc_(r.requestNumber) + ' — ' + esc_(r.trackName); }

/** Called right after a registration is saved: account, owner link, status, auto-assignment, confirmation mail. */
function postRegister_(number) {
  var r = readRecord_(number);
  var uid = ensureAccount_(r.email, r.nameAr, 'user');
  dbPatch_('participations/' + number, { ownerUid: uid, reviewStatus: 'Submitted' });
  audit_(null, 'submission.create', { number: number, track: r.trackCode, ownerUid: uid });
  autoAssign_(number);
  mail_('confirm:' + number, r.email, 'تأكيد استلام مشاركتك', 'تم استلام مشاركتك', 'رقم المشاركة: ' + label_(r), link_(), 'متابعة المشاركة');
  try { sendSetupMail_(r.email, r.nameAr); } catch (e) { console.error(e); }
}
function autoAssign_(number) {
  return withLock_(function () {
    var r = readRecord_(number); if (r.assignedTo) return r.assignedTo;
    var all = dbGet_('participations') || {}, loads = {};
    Object.keys(all).forEach(function (k) { var x = all[k]; if (x.assignedTo && ['Approved', 'Rejected'].indexOf(x.reviewStatus) < 0) loads[x.assignedTo] = (loads[x.assignedTo] || 0) + 1; });
    var uid = pickReviewer_(dbGet_('system/reviewers'), loads, r.trackCode);
    dbPatch_('participations/' + number, uid ? { assignedTo: uid, assignedAt: Date.now(), assignmentStatus: 'assigned' } : { assignmentStatus: 'unassigned' });
    if (uid) { audit_(null, 'assign.auto', { number: number, to: uid }); notifyReviewer_(uid, r, 'assign:' + number + ':' + uid, 'طلب جديد مسند إليك'); }
    return uid;
  });
}
function notifyReviewer_(uid, r, key, title) {
  var rv = dbGet_('system/reviewers/' + uid); if (rv && rv.email) mail_(key, rv.email, title, title, 'المشاركة: ' + label_(r), link_(), 'فتح لوحة المراجعة');
}
function rvAssign_(b) {
  var c = caller_(b.idToken); need_(c, ['admin', 'superadmin']);
  var number = validNumber_(b.requestNumber);
  if (!b.uid) { var u = autoAssign_(number); return { ok: true, assignedTo: u }; }
  var rv = dbGet_('system/reviewers/' + b.uid); if (!rv || rv.active === false) throw invalid_('المراجع غير متاح');
  var r = readRecord_(number), prev = r.assignedTo || null;
  dbPatch_('participations/' + number, { assignedTo: b.uid, assignedAt: Date.now(), assignmentStatus: 'assigned' });
  audit_(c, prev ? 'assign.change' : 'assign.manual', { number: number, from: prev, to: b.uid });
  notifyReviewer_(b.uid, r, 'assign:' + number + ':' + b.uid, prev ? 'تم تغيير المراجع المسؤول — أُسند إليك طلب' : 'طلب جديد مسند إليك');
  return { ok: true, assignedTo: b.uid };
}
/** Status change. Reviewers act only on their assigned requests; the owner only resubmits. */
function rvAct_(b) {
  var c = caller_(b.idToken), number = validNumber_(b.requestNumber), r = readRecord_(number);
  var owner = r.ownerUid === c.uid, staff = ['admin', 'superadmin'].indexOf(c.role) >= 0 || (c.role === 'reference' && r.assignedTo === c.uid);
  if (!owner && !staff) throw fail_('FORBIDDEN', 'ليست لديك صلاحية على هذا الطلب');
  var from = r.reviewStatus || 'Submitted', to = String(b.to || '');
  if (!canTransition_(staff ? 'staff' : 'owner', from, to)) throw invalid_('انتقال غير مسموح من ' + from + ' إلى ' + to);
  var note = String(b.note || '').trim().slice(0, 3000);
  if ((to === 'Requires Modification' || to === 'Rejected') && !note) throw invalid_('الملاحظة إلزامية');
  var fields = Array.isArray(b.fields) ? b.fields.slice(0, 30).map(function (x) { return String(x).slice(0, 80); }) : [];
  var now = Date.now(), patch = { reviewStatus: to, updatedAt: now };
  if (to === 'Requires Modification') patch.modificationRequest = { note: note, fields: fields, at: now };
  patch['history/' + now] = { from: from, to: to, by: c.uid, role: c.role, note: owner ? '' : note, at: now };
  dbPatch_('participations/' + number, patch);
  audit_(c, 'review.' + to, { number: number, from: from });
  var T = { 'Requires Modification': ['طلب تعديل على مشاركتك', 'يرجى مراجعة الملاحظات وإعادة الإرسال.'], 'Approved': ['تم اعتماد مشاركتك', 'مبارك، تم اعتماد مشاركتك.'], 'Rejected': ['نتيجة مراجعة مشاركتك', 'نأسف، لم يتم قبول المشاركة.'], 'Under Review': ['مشاركتك قيد المراجعة', 'بدأت مراجعة مشاركتك.'] };
  if (T[to]) mail_('status:' + number + ':' + to + ':' + now, r.email, T[to][0], T[to][0], T[to][1] + ' ' + label_(r), link_(), 'عرض التفاصيل');
  if (to === 'Resubmitted') { mail_('resub:' + number + ':' + now, r.email, 'تأكيد إعادة إرسال المشاركة', 'تمت إعادة الإرسال', label_(r), link_(), 'متابعة'); if (r.assignedTo) notifyReviewer_(r.assignedTo, r, 'resub-rv:' + number + ':' + now, 'أُعيد إرسال مشاركة للمراجعة'); }
  return { ok: true, status: to };
}
function auditList_(b) { var c = caller_(b.idToken); need_(c, ['superadmin']); return { ok: true, log: dbGet_('system/audit') || {} }; }
/** Entry point. The original doPost is renamed legacyDoPost_ by tools/patch-code-gs.js and still serves the registration/upload actions. */
function doPost(e) {
  if (!e || !e.postData) return json_({ ok: false, code: 'BAD_REQUEST', message: 'طلب غير صالح' });

  var mfaOut = mfaPreRoute_(e);   // بوابة التحقق بخطوتين (في sf17-mfa.gs)
  if (mfaOut) return mfaOut;

  var extra = sf17Extra_(e);
  if (extra) return extra;

  var routes = { acctCreate: acctCreate_, acctSetRole: acctSetRole_, acctActive: acctActive_, acctList: acctList_, rvAssign: rvAssign_, rvAct: rvAct_, auditList: auditList_, rvReviewers: rvReviewers_ };
  var body; try { body = JSON.parse(e.postData.contents); } catch (x) { return legacyDoPost_(e); }
  if (!Object.prototype.hasOwnProperty.call(routes, body.action)) return legacyDoPost_(e);
  try { return json_(routes[body.action](body)); }
  catch (ex) {
    if (ex && ex.publicCode) return json_({ ok: false, code: ex.publicCode, message: ex.message });
    console.error(ex && ex.stack ? ex.stack : String(ex));
    return json_({ ok: false, code: 'SERVER', message: 'حدث خطأ مؤقت، يرجى المحاولة مرة أخرى' });
  }
}

function rvReviewers_(b) { var c = caller_(b.idToken); need_(c, ['admin', 'superadmin']); var rv = dbGet_('system/reviewers') || {};
  return { ok: true, reviewers: Object.keys(rv).filter(function (k) { return rv[k].active !== false; }).map(function (k) { return { uid: k, name: rv[k].name }; }) }; }