/* =========================================================
   sf17-mfa.gs (v2) — مستقل، كل أسمائه بادئتها mfa لتفادي التعارض.
   احذف ملف sf17-mfa.gs القديم من المشروع وضع هذا بدله.

   الربط: أول سطرين داخل doPost(e):

     var mfaOut = mfaPreRoute_(e);
     if (mfaOut) return mfaOut;

   ثم Deploy > Manage deployments > Edit > New version > Deploy
========================================================= */

var MFA_TTL = 12 * 3600 * 1000;
var MFA_TERMS_KEY = 'SF17_TERMS_VERSION';
var MFA_OPEN = ['mfaStart', 'mfaStatus', 'otpSend', 'otpVerify', 'totpVerify', 'mfaLogout'];
// إجراءات لوحة التحكم التي تتطلب توثيقًا. أضف هنا أي إجراء محمي آخر.
var MFA_GATED = ['sf17Caps', 'sf17List', 'sf17GeoLog', 'acctUpdate', 'acctDelete', 'acctCreate',
  'acctSetRole', 'acctActive', 'acctList', 'rvAssign', 'rvAct', 'auditList', 'rvReviewers'];
var MFA_B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
var MFA_API_KEY_DEFAULT = 'AIzaSyAWTx0xMdZEFcI9d_gB-Qw_atFXftXHL9U';

/* ---------- نقطة الدخول ---------- */
function mfaOut_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function mfaPreRoute_(e) {
  if (!e || !e.postData || !e.postData.contents) return null;
  var body;
  try { body = JSON.parse(e.postData.contents); } catch (x) { return null; }
  var action = String(body.action || '');
  if (action === 'mfaPing') return mfaOut_({ ok: true, v: 2 });
  var isMfa = /^(mfa|otp|totp|terms)/.test(action);
  if (!isMfa && MFA_GATED.indexOf(action) < 0) return null;   // غير معنيّ: يكمل doPost طبيعيًا

  try {
    var c = mfaCaller_(body.idToken);
    var r = mfaHandle_(action, body, c.uid, c.email, c.role);
    if (r) return mfaOut_(r);
    if (!mfaVerified_(c.uid)) return mfaOut_({ ok: false, code: 'MFA_REQUIRED', message: 'يلزم التحقق بخطوتين' });
    return null;                                               // موثّق: يكمل إلى الإجراء الأصلي
  } catch (ex) {
    console.error(ex && ex.stack ? ex.stack : String(ex));
    return mfaOut_({ ok: false, code: (ex && ex.publicCode) || 'AUTH', message: (ex && ex.message) || 'تعذر التحقق من الجلسة' });
  }
}

/* هوية المتصل: يستخدم caller_ الموجودة عندك إن وُجدت، وإلا يتحقق عبر Firebase */
function mfaCaller_(idToken) {
  if (!idToken) throw new Error('الجلسة غير صالحة');
  var c = null;
  if (typeof caller_ === 'function') {
    c = caller_(idToken);
    if (c && c.uid && !c.email) c.email = mfaEmailFromToken_(idToken);
    if (c && c.uid) return { uid: c.uid, email: c.email || '', role: c.role || '' };
  }
  var key = PropertiesService.getScriptProperties().getProperty('FIREBASE_API_KEY') || MFA_API_KEY_DEFAULT;
  var res = UrlFetchApp.fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + key, {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    payload: JSON.stringify({ idToken: idToken })
  });
  if (res.getResponseCode() !== 200) throw new Error('الجلسة غير صالحة');
  var u = (JSON.parse(res.getContentText()).users || [])[0];
  if (!u) throw new Error('الجلسة غير صالحة');
  var claims = mfaJwt_(idToken);
  return { uid: u.localId, email: u.email || claims.email || '', role: claims.role || '' };
}
function mfaJwt_(t) {
  try { return JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(String(t).split('.')[1])).getDataAsString()); }
  catch (e) { return {}; }
}
function mfaEmailFromToken_(t) { return mfaJwt_(t).email || ''; }

/* ---------- تخزين ---------- */
function mfaProps_() { return PropertiesService.getScriptProperties(); }
function mfaGet_(k, d) { var v = mfaProps_().getProperty(k); return v ? JSON.parse(v) : d; }
function mfaSet_(k, v) { mfaProps_().setProperty(k, JSON.stringify(v)); }
function mfaUser_(uid) { return mfaGet_('U_' + uid, {}); }
function mfaSaveUser_(uid, u) { mfaSet_('U_' + uid, u); }

/* ---------- Base32 / TOTP ---------- */
function mfaB32enc_(bytes) {
  var bits = '', out = '', i;
  for (i = 0; i < bytes.length; i++) bits += ((bytes[i] & 255) + 256).toString(2).slice(1);
  for (i = 0; i < bits.length; i += 5) out += MFA_B32.charAt(parseInt(bits.substr(i, 5).padEnd(5, '0'), 2));
  return out;
}
function mfaB32dec_(s) {
  var bits = '', out = [], i;
  for (i = 0; i < s.length; i++) bits += MFA_B32.indexOf(s.charAt(i)).toString(2).padStart(5, '0');
  for (i = 0; i + 8 <= bits.length; i += 8) { var v = parseInt(bits.substr(i, 8), 2); out.push(v > 127 ? v - 256 : v); }
  return out;
}
function mfaTotp_(secret, counter) {
  var msg = [0, 0, 0, 0, (counter >>> 24) & 255, (counter >>> 16) & 255, (counter >>> 8) & 255, counter & 255]
    .map(function (x) { return x > 127 ? x - 256 : x; });
  var h = Utilities.computeHmacSignature(Utilities.MacAlgorithm.HMAC_SHA_1, msg, mfaB32dec_(secret))
    .map(function (x) { return x & 255; });
  var o = h[19] & 15;
  var n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1000000).padStart(6, '0');
}
function mfaTotpOk_(secret, code) {
  var c = Math.floor(Date.now() / 30000);
  code = String(code || '').trim();
  return [-1, 0, 1].some(function (d) { return mfaTotp_(secret, c + d) === code; });
}
function mfaRnd_(n) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid() + Math.random() + Date.now()).slice(0, n);
}
function mfaHash_(s) { return mfaB32enc_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s)); }

/* ---------- حالة التوثيق ---------- */
function mfaVerified_(uid) { return (mfaGet_('V_' + uid, 0) || 0) > Date.now(); }
function mfaMark_(uid) { mfaSet_('V_' + uid, Date.now() + MFA_TTL); }
function mfaClear_(uid) { mfaProps_().deleteProperty('V_' + uid); }

/* ---------- الإجراءات ---------- */
function mfaHandle_(action, b, uid, email, role) {
  if (!/^(mfa|otp|totp|terms)/.test(action || '')) return null;
  if (MFA_OPEN.indexOf(action) < 0 && !mfaVerified_(uid)) return { ok: false, code: 'MFA_REQUIRED', message: 'يلزم التحقق بخطوتين' };

  var u = mfaUser_(uid), ver = mfaGet_(MFA_TERMS_KEY, 1);

  switch (action) {
    case 'mfaStart':
      mfaClear_(uid);
      return { ok: true, totp: !!u.secret };

    case 'mfaStatus':
      return { ok: true, totp: !!u.secret, verified: mfaVerified_(uid), termsVersion: ver, termsAccepted: u.terms === ver };

    case 'mfaLogout':
      mfaClear_(uid);
      return { ok: true };

    case 'otpSend': {
      if (!email) return { ok: false, message: 'لا يوجد بريد مرتبط بالحساب' };
      if (u.otpAt && Date.now() - u.otpAt < 60000) return { ok: false, message: 'انتظر دقيقة قبل إعادة الإرسال' };
      var n = mfaRnd_(4).reduce(function (a, x) { return a * 256 + (x & 255); }, 0);
      var code = String(n % 1000000).padStart(6, '0');
      u.otp = mfaHash_(uid + code); u.otpExp = Date.now() + 10 * 60000; u.otpAt = Date.now(); u.tries = 0;
      mfaSaveUser_(uid, u);
      MailApp.sendEmail({
        to: email,
        subject: 'رمز التحقق - الملتقى العلمي 17',
        name: 'الملتقى العلمي 17',
        htmlBody: '<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;font-size:15px">رمز التحقق الخاص بك:' +
          '<h2 style="letter-spacing:6px;color:#002670">' + code + '</h2>' +
          'صالح لمدة 10 دقائق. لا تشاركه مع أي شخص.</div>'
      });
      return { ok: true };
    }

    case 'otpVerify': {
      if (!u.otp || Date.now() > u.otpExp || (u.tries || 0) >= 5) return { ok: false, message: 'انتهت صلاحية الرمز، اطلب رمزًا جديدًا' };
      u.tries = (u.tries || 0) + 1;
      if (mfaHash_(uid + String(b.code || '').trim()) !== u.otp) { mfaSaveUser_(uid, u); return { ok: false, message: 'الرمز غير صحيح' }; }
      u.otp = null; mfaSaveUser_(uid, u); mfaMark_(uid);
      return { ok: true };
    }

    case 'totpVerify': {
      if (!u.secret) return { ok: false, message: 'Google Authenticator غير مربوط لهذا الحساب' };
      u.fails = u.fails || 0;
      if (u.failAt && Date.now() - u.failAt > 10 * 60000) u.fails = 0;
      if (u.fails >= 8) return { ok: false, message: 'محاولات كثيرة. انتظر 10 دقائق' };
      if (!mfaTotpOk_(u.secret, b.code)) { u.fails++; u.failAt = Date.now(); mfaSaveUser_(uid, u); return { ok: false, message: 'الرمز غير صحيح' }; }
      u.fails = 0; mfaSaveUser_(uid, u); mfaMark_(uid);
      return { ok: true };
    }

    case 'totpSetup':
      u.pending = mfaB32enc_(mfaRnd_(20)); mfaSaveUser_(uid, u);
      return {
        ok: true, secret: u.pending,
        uri: 'otpauth://totp/' + encodeURIComponent('SF17:' + email) + '?secret=' + u.pending + '&issuer=' + encodeURIComponent('الملتقى العلمي 17')
      };

    case 'totpConfirm':
      if (!u.pending || !mfaTotpOk_(u.pending, b.code)) return { ok: false, message: 'الرمز غير صحيح' };
      u.secret = u.pending; u.pending = null; mfaSaveUser_(uid, u);
      return { ok: true };

    case 'totpDisable':
      if (!u.secret || !mfaTotpOk_(u.secret, b.code)) return { ok: false, message: 'الرمز غير صحيح' };
      u.secret = null; mfaSaveUser_(uid, u);
      return { ok: true };

    case 'termsAccept':
      u.terms = ver; u.termsAt = Date.now(); mfaSaveUser_(uid, u);
      return { ok: true };

    case 'termsBump':
      if (role !== 'superadmin') return { ok: false, message: 'غير مصرح' };
      mfaSet_(MFA_TERMS_KEY, ver + 1);
      return { ok: true, version: ver + 1 };
  }
  return null;
}

/* اختبار من المحرر: شغّل هذه الدالة لتتأكد أن الملف يُحمَّل بلا أخطاء */
function mfaSelfTest() {
  var s = mfaB32enc_(mfaRnd_(20));
  Logger.log('secret=' + s + ' code=' + mfaTotp_(s, Math.floor(Date.now() / 30000)));
}