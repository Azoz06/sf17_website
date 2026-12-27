/** Accounts + roles through the Identity Toolkit admin REST API (no Cloud Functions needed). Roles = Firebase custom claims. */
var ROLES = ['user', 'reference', 'admin', 'superadmin'];
function prop_(n) { return PropertiesService.getScriptProperties().getProperty(n) || ''; }
function idt_(url, payload) {
  var res = UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json', headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, payload: JSON.stringify(payload), muteHttpExceptions: true });
  if (res.getResponseCode() > 299) throw new Error('IDT ' + res.getResponseCode() + ' ' + res.getContentText());
  return JSON.parse(res.getContentText() || '{}');
}
function idtProject_() { return 'https://identitytoolkit.googleapis.com/v1/projects/' + (prop_('FIREBASE_PROJECT_ID') || 'sf17-public'); }

/** Verifies the caller's Firebase ID token; the role is read from the live account record, never from the browser. */
function caller_(idToken) {
  var res = UrlFetchApp.fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + encodeURIComponent(prop_('FIREBASE_API_KEY')), { method: 'post', contentType: 'application/json', payload: JSON.stringify({ idToken: String(idToken || '') }), muteHttpExceptions: true });
  var u = res.getResponseCode() === 200 ? (JSON.parse(res.getContentText()).users || [])[0] : null;
  if (!u || u.disabled) throw fail_('FORBIDDEN', 'ليست لديك صلاحية الوصول');
  var claims = {}; try { claims = JSON.parse(u.customAttributes || '{}'); } catch (e) {}
  return { uid: u.localId, email: u.email, role: ROLES.indexOf(claims.role) >= 0 ? claims.role : 'user' };
}
function need_(c, roles) { if (roles.indexOf(c.role) < 0) throw fail_('FORBIDDEN', 'ليست لديك صلاحية لهذا الإجراء'); }

function findAccount_(email) { return (idt_(idtProject_() + '/accounts:lookup', { email: [email] }).users || [])[0] || null; }
/** Creates the account if missing (never with a password), sets the role claim and the users/ profile; returns uid. */
function ensureAccount_(email, name, role) {
  email = SF17.normalizeEmail(email);
  var u = findAccount_(email);
  if (!u) u = idt_(idtProject_() + '/accounts', { email: email, displayName: name || '' });
  var uid = u.localId;
  var claims = {}; try { claims = JSON.parse(u.customAttributes || '{}'); } catch (e) {}
  if (claims.role !== role && !(role === 'user' && ROLES.indexOf(claims.role) > 0)) idt_(idtProject_() + '/accounts:update', { localId: uid, customAttributes: JSON.stringify({ role: role }) });
  var cur = dbGet_('users/' + uid);
  if (!cur) dbPut_('users/' + uid, { name: name || '', email: email, role: role, active: true, createdAt: Date.now() });
  return uid;
}
function setupLink_(email) { return idt_(idtProject_() + '/accounts:sendOobCode', { requestType: 'PASSWORD_RESET', email: email, returnOobLink: true }).oobLink; }
function sendSetupMail_(email, name) {
  mail_('setup:' + email + ':' + Math.floor(Date.now() / 3600000), email, 'تفعيل حسابك في الملتقى العلمي 17', 'مرحبًا ' + name, 'تم إنشاء حسابك. اضغط الزر لتعيين كلمة المرور (الرابط للاستخدام مرة واحدة).', setupLink_(email), 'تعيين كلمة المرور');
}

function acctCreate_(b) {
  var c = caller_(b.idToken); need_(c, ['superadmin']);
  if (ROLES.indexOf(b.role) < 0) throw invalid_('دور غير صالح');
  var name = String(b.name || '').trim().slice(0, 120), email = SF17.normalizeEmail(b.email);
  if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw invalid_('الاسم أو البريد غير صحيح');
  var uid = ensureAccount_(email, name, b.role);
  if (b.role !== 'user') idt_(idtProject_() + '/accounts:update', { localId: uid, customAttributes: JSON.stringify({ role: b.role }) });
  dbPatch_('users/' + uid, { name: name, email: email, role: b.role, active: true });
  if (b.role === 'reference') dbPatch_('system/reviewers/' + uid, { name: name, email: email, active: true, tracks: (dbGet_('system/reviewers/' + uid + '/tracks') || []) });
  audit_(c, 'account.create', { uid: uid, role: b.role });
  try { sendSetupMail_(email, name); } catch (e) { console.error(e); }
  return { ok: true, uid: uid };
}
function acctSetRole_(b) {
  var c = caller_(b.idToken); need_(c, ['superadmin']);
  if (ROLES.indexOf(b.role) < 0 || b.uid === c.uid) throw invalid_('لا يمكن تنفيذ هذا التغيير');
  idt_(idtProject_() + '/accounts:update', { localId: b.uid, customAttributes: JSON.stringify({ role: b.role }) });
  dbPatch_('users/' + b.uid, { role: b.role });
  var u = dbGet_('users/' + b.uid) || {};
  if (b.role === 'reference') dbPatch_('system/reviewers/' + b.uid, { name: u.name || '', email: u.email || '', active: u.active !== false });
  else if (dbGet_('system/reviewers/' + b.uid)) dbPatch_('system/reviewers/' + b.uid, { active: false });
  audit_(c, 'account.role', { uid: b.uid, role: b.role });
  return { ok: true };
}
function acctActive_(b) {
  var c = caller_(b.idToken); need_(c, ['superadmin']);
  if (b.uid === c.uid) throw invalid_('لا يمكنك إيقاف حسابك');
  var on = b.active === true;
  idt_(idtProject_() + '/accounts:update', { localId: b.uid, disableUser: !on });
  dbPatch_('users/' + b.uid, { active: on });
  if (dbGet_('system/reviewers/' + b.uid)) dbPatch_('system/reviewers/' + b.uid, { active: on });
  audit_(c, 'account.active', { uid: b.uid, active: on });
  return { ok: true };
}
function acctList_(b) {
  var c = caller_(b.idToken); need_(c, ['superadmin']);
  var all = dbGet_('users') || {};
  return { ok: true, users: Object.keys(all).map(function (k) { return Object.assign({ uid: k }, all[k]); }) };
}
/** Run ONCE from the editor: set script property SUPERADMIN_EMAIL (and SUPERADMIN_NAME) first. */
function bootstrapSuperAdmin() {
  var email = prop_('SUPERADMIN_EMAIL'); if (!email) throw new Error('Set SUPERADMIN_EMAIL');
  var uid = ensureAccount_(email, prop_('SUPERADMIN_NAME') || 'Super Admin', 'superadmin');
  idt_(idtProject_() + '/accounts:update', { localId: uid, customAttributes: JSON.stringify({ role: 'superadmin' }) });
  dbPatch_('users/' + uid, { role: 'superadmin', active: true });
  console.log('Super admin role set for ' + email + ' (uid ' + uid + ').');
  try { console.log('Setup link (open once): ' + setupLink_(SF17.normalizeEmail(email))); }
  catch (e) { console.log('Could not create a setup link (' + e + '). Use Firebase Console > Authentication > the user > reset password, or add the user there with a password.'); }
}
