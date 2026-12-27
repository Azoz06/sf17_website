const fs = require('fs'), vm = require('vm'), assert = require('assert');
const ctx = {}; vm.createContext(ctx); vm.runInContext(fs.readFileSync(__dirname + '/../apps-script/Quota.gs', 'utf8'), ctx);
const mk = p => { for (let d = 0; d < 10; d++) if (ctx.validNationalId_(p + d)) return p + d; };
const id = n => mk('1' + String(n).padStart(8, '0'));
const store = {};
function reg(ids, axis, num) {            // leader first; applies atomically only if all pass
  const people = ids.map(i => ({ hash: i }));
  const errs = ctx.planQuota_(people, axis, h => store[h]);
  if (errs.length) return errs;
  ids.forEach(i => (store[i] = store[i] || {})[axis] = num); return [];
}
let n = 0; const t = (name, fn) => { fn(); console.log('PASS', ++n, name); };
const A = id(1), B = id(2), C = id(3);
t('invalid national id rejected', () => assert(!ctx.validNationalId_('1234567890')));
t('4 different tracks allowed (2 in same category AC+AA, plus BA, CD)', () => ['AC','AA','BA','CD'].forEach((x,i) => assert.equal(reg([A], x, 'R'+i).length, 0)));
t('5th participation blocked', () => assert.equal(reg([A], 'CC', 'R9')[0].code, 'LIMIT'));
t('same track twice blocked even from another category request', () => assert.equal(reg([A], 'AC', 'R8')[0].code, 'DUP_AXIS'));
t('team: leader and all members counted', () => { assert.equal(reg([B, C, id(4)], 'CA', 'T1').length, 0); [B, C, id(4)].forEach(h => assert(store[h].CA)); });
t('member already in track cannot join another team (same track)', () => assert.equal(reg([id(5), C], 'CA', 'T2')[0].code, 'DUP_AXIS'));
t('member at limit cannot join via team', () => assert.equal(reg([id(6), A], 'CE', 'T3')[0].code, 'LIMIT'));
t('team failure is atomic (leader not counted)', () => assert(!store[id(6)]));
t('duplicate member in same team blocked', () => assert.equal(reg([id(7), id(8), id(8)], 'CF', 'T4')[0].code, 'DUP_MEMBER'));
t('leader repeated as member blocked', () => assert.equal(reg([id(9), id(9)], 'CF', 'T5')[0].code, 'DUP_MEMBER'));
t('leader in one track + member in another counts separately', () => { assert.equal(reg([C], 'BB', 'T6').length, 0); assert.equal(Object.keys(store[C]).length, 2); });
// ---- workflow + patcher ----
const wctx = {}; vm.createContext(wctx); vm.runInContext(fs.readFileSync(__dirname + '/../apps-script/Workflow.gs', 'utf8'), wctx);
t('flow: reviewer cannot resubmit, owner can', () => { assert(!wctx.canTransition_('staff','Requires Modification','Resubmitted')); assert(wctx.canTransition_('owner','Requires Modification','Resubmitted')); });
t('flow: no skipping / no leaving final states', () => { assert(!wctx.canTransition_('staff','Submitted','Approved')); assert(!wctx.canTransition_('staff','Approved','Rejected')); });
t('assignment: least load, skips inactive, honors tracks', () => { const rv = { a:{active:true,tracks:[]}, b:{active:true,tracks:['CA']}, c:{active:false,tracks:[]} };
  assert.equal(wctx.pickReviewer_(rv, {a:3,b:1}, 'CA'), 'b'); assert.equal(wctx.pickReviewer_(rv, {a:3,b:1}, 'AC'), 'a'); assert.equal(wctx.pickReviewer_({c:rv.c}, {}, 'AC'), null); });
t('patcher applies to a fixture and is idempotent', () => { const cp = require('child_process'), p = '/tmp/Code.fixture.gs';
  fs.writeFileSync(p, 'function doPost(e) {}\nfunction registrantKeys_(r) {}\nreturn { record: r, files: out };\nkeys.forEach(function (key) { update[key] = num; });\nif (isNew && !record.attachments.length) syncSheets_(number);\n');
  cp.execFileSync('node', [__dirname + '/../tools/patch-code-gs.js', p]); const out = fs.readFileSync(p, 'utf8');
  ['legacyDoPost_','registrantKeysLegacy_','collectMembers_(d)','quotaUpdate_(clean.members','postRegister_(number)'].forEach(x => assert(out.includes(x))); cp.execFileSync('node', [__dirname + '/../tools/patch-code-gs.js', p]); });
