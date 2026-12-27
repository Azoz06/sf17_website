/**
 * إضافة للوحة تحكم الملتقى العلمي 17: تعديل الحسابات وحذفها وسجل الدخول بالموقع.
 *
 * 1) أضف هذا الملف كملف جديد داخل مشروع Apps Script الحالي (المشروع الذي يشير إليه apiUrl).
 * 2) أضف هذين السطرين في أول دالة doPost(e) الموجودة، دون تغيير بقيتها:
 *        var extra = sf17Extra_(e);
 *        if (extra) return extra;
 * 3) في appsscript.json أضف إلى oauthScopes (لا تحذف الصلاحيات الحالية):
 *        https://www.googleapis.com/auth/script.external_request
 *        https://www.googleapis.com/auth/identitytoolkit
 *        https://www.googleapis.com/auth/firebase.database
 *        https://www.googleapis.com/auth/userinfo.email
 *    إذا لم تكن القائمة موجودة فانسخ إليها أولًا كل الصلاحيات الظاهرة في «نظرة عامة» بالمشروع.
 * 4) حساب Google المالك للسكربت يجب أن يملك صلاحية على مشروع Firebase ‏sf17-public.
 * 5) شغّل sf17Authorize مرة واحدة للموافقة، ثم: نشر > إدارة عمليات النشر > تعديل > إصدار جديد.
 */
var SF17X = {
  project: 'sf17-public',
  apiKey: 'AIzaSyAWTx0xMdZEFcI9d_gB-Qw_atFXftXHL9U', // مفتاح الويب العام نفسه المستخدم في الواجهة
  db: 'https://sf17-public-default-rtdb.firebaseio.com',
  idp: 'https://identitytoolkit.googleapis.com/v1/',
  actions: ['sf17Caps', 'sf17GeoLog', 'sf17List', 'acctUpdate', 'acctDelete']
};

function sf17Authorize() {
  sf17Db_('get', 'users', null, '?shallow=true');
  console.log('تم التحقق من الوصول إلى قاعدة البيانات');
}

/** تُرجع null إذا لم يكن الإجراء من إجراءات هذا الملف، فيكمل doPost عمله المعتاد. */
function sf17Extra_(e) {
  var a;
  try { a = JSON.parse(e.postData.contents); } catch (err) { return null; }
  if (!a || SF17X.actions.indexOf(a.action) < 0) return null;
  var out;
  try {
    var me = sf17Caller_(a.idToken);
    if (a.action !== 'sf17Caps' && a.action !== 'sf17GeoLog' && me.role !== 'superadmin') throw sf17Err_('هذه العملية للإدارة العليا فقط');
    if (a.action === 'sf17Caps') out = { sf17: true };
    else if (a.action === 'sf17GeoLog') out = sf17GeoLog_(me, a);
    else if (a.action === 'sf17List') out = {
      logins: sf17Db_('get', 'sf17LoginLog', null, '?orderBy=%22%24key%22&limitToLast=500') || {},
      changes: sf17Db_('get', 'sf17AccountLog', null, '?orderBy=%22%24key%22&limitToLast=500') || {}
    };
    else out = sf17Change_(me, a);
    out.ok = true;
  } catch (err) {
    console.error(a.action + ': ' + (err.stack || err));
    out = { ok: false, code: 'SF17_ERROR', message: err.userMessage || 'خطأ في الخادم، راجع سجل التنفيذ في Apps Script' };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function sf17Err_(message) {
  var err = new Error(message);
  err.userMessage = message;
  return err;
}

function sf17Fetch_(url, method, body, auth) {
  var options = { method: method, muteHttpExceptions: true, contentType: 'application/json' };
  if (auth) options.headers = { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() };
  if (body !== null && body !== undefined) options.payload = JSON.stringify(body);
  var res = UrlFetchApp.fetch(url, options);
  var code = res.getResponseCode();
  var text = res.getContentText();
  if (code >= 300) {
    if (text.indexOf('EMAIL_EXISTS') >= 0) throw sf17Err_('يوجد حساب آخر بهذا البريد');
    throw new Error('HTTP ' + code + ' ' + text.slice(0, 300));
  }
  return text ? JSON.parse(text) : null;
}

function sf17Db_(method, path, body, query) {
  return sf17Fetch_(SF17X.db + '/' + path + '.json' + (query || ''), method, body, true);
}

function sf17Auth_(operation, body) {
  return sf17Fetch_(SF17X.idp + 'projects/' + SF17X.project + '/accounts:' + operation, 'post', body, true);
}

/** يتحقق من رمز الدخول ثم يقرأ الدور من Firebase Authentication، لا من المتصفح. */
function sf17Caller_(idToken) {
  if (!idToken) throw sf17Err_('يلزم تسجيل الدخول');
  var checked = sf17Fetch_(SF17X.idp + 'accounts:lookup?key=' + SF17X.apiKey, 'post', { idToken: idToken }, false);
  var uid = checked.users[0].localId;
  var user = sf17Auth_('lookup', { localId: [uid] }).users[0];
  if (user.disabled) throw sf17Err_('الحساب موقوف');
  var claims = JSON.parse(user.customAttributes || '{}');
  var profile = sf17Db_('get', 'users/' + uid) || {};
  return { uid: uid, email: user.email || '', name: profile.name || user.displayName || '', role: claims.role || 'user' };
}

function sf17Key_() {
  return Date.now() + '_' + Utilities.getUuid().slice(0, 8);
}

/** ملاحظة: تطبيقات Apps Script لا تصلها عناوين IP للزوار، لذلك لا يُسجل IP. */
function sf17GeoLog_(me, a) {
  var entry = {
    uid: me.uid, email: me.email, name: me.name, role: me.role, at: Date.now(),
    status: String(a.status || '').slice(0, 20), userAgent: String(a.userAgent || '').slice(0, 300)
  };
  var lat = a.lat, lng = a.lng;
  if (entry.status === 'granted' && typeof lat === 'number' && typeof lng === 'number' && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
    entry.lat = lat;
    entry.lng = lng;
    entry.accuracy = Number(a.accuracy) || 0;
  }
  sf17Db_('put', 'sf17LoginLog/' + sf17Key_(), entry);
  return {};
}

function sf17Change_(me, a) {
  var uid = String(a.uid || '');
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid)) throw sf17Err_('معرف الحساب غير صالح');
  var before = sf17Db_('get', 'users/' + uid) || {};
  var data = { uid: uid };

  if (a.action === 'acctUpdate') {
    var name = String(a.name || '').trim();
    var phone = String(a.phone || '').trim();
    if (!name || name.length > 120) throw sf17Err_('الاسم غير صالح');
    if (phone && !/^\+?[0-9\s-]{7,20}$/.test(phone)) throw sf17Err_('رقم التواصل غير صالح');
    var auth = { localId: uid, displayName: name };
    var profile = { name: name, phone: phone, updatedAt: Date.now() };
    if (a.email !== undefined) {
      var email = String(a.email).trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw sf17Err_('البريد غير صالح');
      var current = sf17Auth_('lookup', { localId: [uid] }).users[0].email;
      if (email !== String(current).toLowerCase()) {
        if (uid === me.uid) throw sf17Err_('لا يمكنك تغيير بريدك من هنا');
        auth.email = email;
      }
      profile.email = email;
    }
    sf17Auth_('update', auth);
    sf17Db_('patch', 'users/' + uid, profile);
    // سجل المراجع يستخدمه الإسناد والإشعارات البريدية
    if (sf17Db_('get', 'system/reviewers/' + uid)) {
      var reviewer = { name: name };
      if (profile.email) reviewer.email = profile.email;
      sf17Db_('patch', 'system/reviewers/' + uid, reviewer);
    }
    data.name = name;
    data.phone = phone;
    if (auth.email) data.email = auth.email;
  } else {
    if (uid === me.uid) throw sf17Err_('لا يمكنك حذف حسابك');
    var all = sf17Db_('get', 'participations') || {};
    var pending = Object.keys(all).filter(function (key) {
      var r = all[key];
      return r.assignedTo === uid && ['Approved', 'Rejected'].indexOf(r.reviewStatus) < 0;
    }).length;
    if (pending) throw sf17Err_('أعد توزيع الطلبات غير المنتهية لهذا المراجع أولًا (' + pending + ')');
    // يُزال من قائمة المراجعين أولًا حتى لا يُسند إليه طلب جديد
    sf17Db_('delete', 'system/reviewers/' + uid);
    sf17Auth_('delete', { localId: uid });
    sf17Db_('delete', 'users/' + uid);
    data.name = before.name || '';
    data.email = before.email || '';
  }

  sf17Db_('put', 'sf17AccountLog/' + sf17Key_(), {
    type: a.action, uid: me.uid, name: me.name, email: me.email, role: me.role, data: data, result: 'success'
  });
  return {};
}