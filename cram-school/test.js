// 執行：node test.js
const assert = require('assert'), init = require('./vendor/sql.js'), D = require('./db.js');
init().then(async SQL => {
  const T = '2026-12-27', fresh = () => { const d = new SQL.Database(); d.run(D.SCHEMA); d.run('PRAGMA foreign_keys=ON'); return d; };
  const db = fresh(); D.seed(db, T);
  const bal = id => D.one(db, 'SELECT * FROM balances WHERE student_id=?', [id]), n = sql => D.one(db, sql).n;
  const st = D.all(db, 'SELECT * FROM students');
  assert.equal(st.length, 40);
  for (const s of st) assert.match(s.id, new RegExp(`^${s.enroll_date.slice(0, 4)}[2-9A-HJ-NP-Z]{4}$`));
  assert.ok(n('SELECT MIN(available) n FROM balances') >= 0);
  assert.equal(D.one(db, "SELECT GROUP_CONCAT(s.name) g FROM teacher_subjects x JOIN teachers t ON t.id=x.teacher_id JOIN subjects s ON s.id=x.subject_id WHERE t.name='京默成'").g, '英文,數學,自然');
  assert.ok(n('SELECT COUNT(*) n FROM (SELECT 1 FROM lesson_students GROUP BY lesson_id HAVING COUNT(DISTINCT subject_id)=2)') > 0, '有兩科同堂的例子');
  for (let i = 1; i < 7; i++) { const d = fresh(); D.seed(d, D.addDays(T, i)); d.close(); } // 任何一天都排得進去
  assert.equal(D.SLOTS.length, 28);
  assert.equal(D.parseDate('101/3/5'), '2012-03-05'); assert.equal(D.parseDate('2013-02-29'), null);
  assert.deepEqual(D.parseCSV('a,"b,""c"\r\n1,2'), [['a', 'b,"c'], ['1', '2']]);
  // 匯入
  const head = ['姓名 *', '出生日期 *', '家長姓名 *', '家長電話 *', '入會日期 *', '購買堂數', '想上科目', '可上課時段', '年級'];
  const r = D.checkImport(db, [head, ['測試甲', '2013/5/6', '測家長', 900000999, '2026/12/1', '10堂', '英文、數學', '週一18：15、週六 x', '國一'],
    ['測試甲', '2013-05-06', '測家長', '0900000999', '2026-12-01'], ['', '2013/2/30', '乙', '123', '2026/1/1', 7, '不存在', '週一 X', '七年級'], []], T);
  assert.deepEqual(r.map(x => x.errors.length), [0, 1, 7]);
  assert.equal(r[0].extra.slots, '週一 18:15、週六 10:30');
  const [a, b, c] = ['甲', '乙', '丙'].map(name => D.addStudent(db, { ...r[0].data, name }, r[0].extra, T));
  // 2027-03-08 是週一；老師 1 教英數自
  const L = { teacher_id: 1, date: '2027-03-08', code: 'A' };
  assert.throws(() => D.placeStudent(db, L, a, 2), /沒有可用的堂數/);
  for (const x of D.billList(db, T)) if (x.due) D.addEntry(db, x.id, { kind: '收款', amount: x.due, date: T, note: '測試' });
  assert.throws(() => D.placeStudent(db, L, a, 2), /沒有開放排課/);
  D.setShifts(db, 1, '2027-03-08', ['週一 16:30', '週一 18:15'], 4); D.setShifts(db, 5, '2027-03-08', ['週一 16:30'], 1);
  assert.throws(() => D.placeStudent(db, { ...L, code: 'X' }, a, 2), /週一沒有 X 時段/);
  assert.throws(() => D.placeStudent(db, L, a, 1), /沒有教國文/);
  const id = D.placeStudent(db, L, a, 2);
  assert.equal(D.placeStudent(db, L, b, 3), id); // 不同科目也能併成一對二
  assert.throws(() => D.placeStudent(db, L, c, 2), /2 位學生/);
  assert.throws(() => db.run('INSERT INTO lesson_students (lesson_id,student_id,subject_id) VALUES (?,?,2)', [id, c]), /2 位學生/);
  assert.throws(() => D.placeStudent(db, { ...L, teacher_id: 5 }, a, 2), /甲.*已經有課/);
  assert.throws(() => D.setShifts(db, 1, '2027-03-08', ['週一 18:15']), /不能取消/); D.setShifts(db, 1, '2027-03-08', ['週一 16:30', '週一 18:15']);
  db.run("INSERT INTO duties VALUES (1,'2027-03-08','18:15','行政')");
  assert.throws(() => D.placeStudent(db, { ...L, code: 'B' }, c, 2), /行政班/);
  // 扣堂：請假不扣，缺席扣
  const set = s => db.run('UPDATE lesson_students SET status=? WHERE lesson_id=? AND student_id=?', [s, id, a]);
  assert.equal(bal(a).available, 9); set('請假'); assert.equal(bal(a).available, 10); set('缺席'); assert.deepEqual([bal(a).remaining, bal(a).available], [9, 9]);
  // 找空位、每週排課、取消後退回
  D.request(db, c, 3, 3, '週一 16:30、週一 18:15', '', T);
  const q = D.one(db, 'SELECT * FROM requests ORDER BY id DESC LIMIT 1'), status = () => D.one(db, 'SELECT status FROM requests WHERE id=?', [q.id]).status;
  assert.deepEqual(D.openSeats(db, q, '2027-03-08').filter(o => o.teacher_id === 1).map(o => [o.date, o.start_time, o.n]), [['2027-03-15', '16:30', 0], ['2027-03-15', '18:15', 0]]);
  D.arrange(db, q.id, { ...L, date: '2027-03-15' }, 2); assert.equal(status(), '待安排');
  D.arrange(db, q.id, { ...L, date: '2027-03-29' }, 1); assert.equal(status(), '已安排');
  assert.equal(D.unseat(db, "student_id=? AND status='已排'", [c]), 3); assert.equal(status(), '待安排'); assert.equal(bal(c).available, 10);
  assert.equal(n('SELECT COUNT(*) n FROM lessons WHERE id NOT IN (SELECT lesson_id FROM lesson_students)'), 0);
  // 值班表：Excel 讀取；已排課的時段會保留
  const duty = D.parseDuty(db, [['值班表'], ['老師', '週一', '星期二', '週六'], ['京默成', 'A、b', '', 'XY'], ['瑤', 'X', '', ''], ['沒這人', 'A', '', '']]);
  assert.deepEqual(duty.map(x => x.errors.length), [0, 1, 1]);
  assert.deepEqual(duty[0].slots, ['週一 16:30', '週一 18:15', '週六 10:30', '週六 13:00']);
  assert.deepEqual(D.saveDuty(db, 1, '2027-03-08', ['週二 16:30']).sort(), ['週一 16:30', '週一 18:15']);
  assert.equal(n("SELECT COUNT(*) n FROM shifts WHERE teacher_id=1 AND date BETWEEN '2027-03-08' AND '2027-03-14'"), 3);
  // 打卡：3/8 老師 1 有 A（課）和 B（行政），應到 16:30、應離 19:45
  const day = (time, date = '2027-03-08') => D.dayPunch(db, 1, '2027-03-08', { date, time }), put = (a, b) => { db.run("DELETE FROM punches WHERE date='2027-03-08'"); db.run("INSERT INTO punches (teacher_id,date,clock_in,clock_out) VALUES (1,'2027-03-08',?,?)", [a, b]); };
  assert.deepEqual([day('10:00').from, day('10:00').to], ['16:30', '19:45']);
  assert.deepEqual(day('10:00').state, ['還沒到時間']); assert.deepEqual(day('17:00').state, ['未打卡']);
  put('16:25', null); assert.deepEqual(day('17:00').state, ['上班中']); assert.deepEqual(day('09:00', '2027-03-09').state, ['忘記打下班卡']);
  put('16:40', '19:30'); assert.deepEqual(day('22:00').state, ['遲到 10 分', '早退 15 分']); assert.equal(day('22:00').minutes, 170);
  put('16:30', '19:45'); assert.deepEqual(day('22:00').state, ['準時']);
  // ---- 簡報的例外情境 ----
  // 三項衝堂：教室額滿
  { const at = { date: '2027-03-22', code: 'A' }; D.setShifts(db, 5, '2027-03-22', ['週一 16:30']);
    D.placeStudent(db, { ...at, teacher_id: 1, room: 'A區' }, a, 2);
    assert.throws(() => D.placeStudent(db, { ...at, teacher_id: 5, room: 'A區' }, b, 2), e => e.clash && /A區.*額滿/.test(e.message));
    assert.throws(() => D.placeStudent(db, { ...at, teacher_id: 5, room: '沒這間' }, b, 2), /沒有/);
    const l5 = D.placeStudent(db, { ...at, teacher_id: 5 }, b, 2); assert.notEqual(D.one(db, 'SELECT room FROM lessons WHERE id=?', [l5]).room, 'A區');
    D.unseat(db, 'lesson_id=?', [l5]); }
  // 請假 → 待補課 → 補課 → 核銷
  const L2 = D.one(db, "SELECT id FROM lessons WHERE teacher_id=1 AND date='2027-03-22'").id, mk = () => D.one(db, 'SELECT * FROM makeup_list WHERE lesson_id=? AND student_id=?', [L2, a]);
  const before = bal(a).available; D.roll(db, L2, a, '請假'); assert.equal(mk().status, '待補課'); assert.equal(bal(a).available, before + 1);
  D.roll(db, L2, a, '出席'); assert.equal(mk(), undefined); D.roll(db, L2, a, '缺席'); assert.equal(bal(a).available, before);
  const pend = D.addChange(db, { makeup_id: mk().id, teacher_id: 1, date: '2027-03-29', code: 'A', reason: '補課' }, T, false);
  assert.equal(mk().status, '待補課'); D.approveChange(db, pend); assert.equal(mk().status, '已排補課'); assert.equal(bal(a).available, before, '缺席已扣過，補課不再扣');
  assert.throws(() => D.approveChange(db, pend), /已經處理/); assert.throws(() => D.roll(db, L2, a, '出席'), /已經排了補課/);
  const ml = D.one(db, 'SELECT lesson_id i FROM lesson_students WHERE makeup_id=?', [mk().id]).i;
  D.roll(db, ml, a, '請假'); assert.equal(mk().status, '待補課'); D.roll(db, ml, a, '出席'); assert.equal(mk().status, '已補課'); assert.equal(bal(a).available, before);
  // 代課：老師、班表、鐘點一起換；同一單不能核准兩次衝堂
  D.setShifts(db, 5, '2027-03-29', ['週一 16:30']);
  assert.ok(D.substitutes(db, D.one(db, 'SELECT * FROM lessons WHERE id=?', [ml])).some(t => t.id === 5));
  D.addChange(db, { lesson_id: ml, teacher_id: 5, date: '2027-03-29', code: 'A', room: '', reason: '老師請假' }, T, true);
  assert.deepEqual(D.one(db, 'SELECT teacher_id t FROM lessons WHERE id=?', [ml]).t, 5); assert.equal(D.one(db, 'SELECT kind k FROM changes ORDER BY id DESC').k, '代課');
  assert.throws(() => D.addChange(db, { lesson_id: ml, teacher_id: 4, date: '2027-03-29', code: 'A', reason: 'x' }, T, true), /沒有教/);
  // 折讓＋轉班差額＋分期＋退費，每一步都要平衡
  const z = D.addStudent(db, { ...r[0].data, name: '丁' }, {}, T), B = D.buy(db, z, 10, 9000, T, { kind: '早鳥折讓', discount: 500, parts: 3 });
  const look = (d = T) => { const x = D.billList(db, d, z)[0]; assert.equal(x.net - x.received - x.open, 0); assert.equal(x.open, x.due); return x; };
  assert.deepEqual([look().net, look().parts.map(p => p.amount)], [8500, [2834, 2833, 2833]]);
  D.addEntry(db, B, { kind: '收款', amount: 2834, date: T }); assert.equal(look().released, 3); assert.throws(() => D.addEntry(db, B, { kind: '收款', amount: 2834, date: T }), /重複入帳/);
  D.addEntry(db, B, { kind: '轉班差額', amount: 1200, date: T }); assert.deepEqual([look().net, look().due], [9700, 6866]);
  assert.equal(look('2027-01-20').overdue, 0); assert.equal(look('2027-02-12').overdue, 2833);
  assert.throws(() => D.addEntry(db, B, { kind: '收款', amount: 6867, date: T }), /超過待收/); assert.throws(() => D.tx(db, () => D.addEntry(db, B, { kind: '退費', amount: 3000, date: T })), /不能超過已收/);
  D.addEntry(db, B, { kind: '退費', amount: 1000, lessons: -1, date: T }); assert.deepEqual([look().net, look().received, look().due, look().lessons], [8700, 1834, 6866, 9]); assert.equal(look('2027-01-20').overdue, 0);
  D.addEntry(db, B, { kind: '收款', amount: 6866, date: T }); assert.equal(look().state, '結清'); assert.equal(bal(z).available, 9);
  D.voidEntry(db, D.one(db, "SELECT id FROM entries WHERE amount=6866").id, '打錯'); assert.equal(look().due, 6866);
  // 預警與指標
  { const d = fresh(); D.seed(d, T); const rk = [...D.risks(d, T).values()], k = D.kpis(d, D.addDays(T, -30), T, T);
    assert.ok(rk.some(x => x.level === '高風險') && rk.some(x => x.streak >= 2)); assert.ok(k.every(([p, q]) => q > 0 && p <= q)); assert.ok(D.billList(d, T).every(x => x.open === x.due)); }
  // PDF：填寫欄位、只有文字（一字一段、部首字）、空白
  { const L = Object.keys(D.COLUMNS), look = row => Object.fromEntries(L.map((t, i) => [t, row[i]]).filter(x => x[1]));
    assert.deepEqual(look(D.formRow({ 姓名: ' 甲 ', 出生日期_年: '2013', 出生日期_月: '5', 出生日期_日: '6', 性別_男: true, '可上課時段_週六 13:00': true, '可上課時段_週一 16:30': true })), { 姓名: '甲', 性別: '男', 出生日期: '2013/5/6', 可上課時段: '週六 13:00、週一 16:30' });
    const put = (x, y, s) => [...s].map((str, i) => ({ x: x + i * 10, y, w: 10, str })), items = [put(50, 100, '姓名*'), put(130, 100, '乙'), put(300, 100, '性別'), put(380, 100, '□男☑女'), put(50, 130, '出⽣⽇期'), put(140, 150, '2014年3月9日'), put(300, 130, '年級'), put(380, 130, '國一'),
      put(50, 170, '可上課時段'), put(130, 170, '10:30–12:00☑週六□週日'), put(130, 190, '18:15–19:45□週一☑週二'), put(50, 210, '個人資料使用說明'), put(130, 230, '姓名不外流')].flat();
    assert.deepEqual(look(D.textRow(items)), { 姓名: '乙', 性別: '女', 出生日期: '2014年3月9日', 年級: '國一', 可上課時段: '週六 10:30、週二 18:15' });
    assert.equal(D.textRow(items.filter(i => i.str !== '乙' && !(i.y === 150))), null); assert.equal(D.textRow([]), null); }
  // 薪水：缺席照算、全請假不算、沒點名要提醒、行政班結束才算、調薪不影響舊月份
  { const d = fresh(), run = (s, p) => d.run(s, p), N = (date, time = '12:00') => ({ date, time }), pay = (m, n) => D.payroll(d, m, n)[0];
    run("INSERT INTO subjects VALUES (1,'數學','數')"); run("INSERT INTO teachers (id,name,short) VALUES (1,'甲','甲')"); const s = D.addStudent(d, { ...r[0].data, name: '戊' }, {}, T);
    ['出席', '缺席', '請假', '已排'].forEach((st, i) => { run('INSERT INTO lessons VALUES (?,1,?,?,?,NULL)', [i + 1, `2027-01-0${i + 4}`, '16:30', '18:00']); run('INSERT INTO lesson_students (lesson_id,student_id,subject_id,status) VALUES (?,?,1,?)', [i + 1, s, st]); });
    run("INSERT INTO duties VALUES (1,'2027-01-08','18:15','整理')");
    assert.equal(pay('2027-01', N('2027-01-31')).total, null);
    run("INSERT INTO rates VALUES (1,'2027-01',600,300),(1,'2027-02',700,350)");
    const x = pay('2027-01', N('2027-01-31')); assert.deepEqual([x.lessons, x.duties, x.unmarked, x.noPunch, x.total], [2, 1, 1, 3, 1500]);
    assert.equal(pay('2027-01', N('2027-01-08', '19:44')).total, 1200); assert.equal(pay('2027-01', N('2027-01-08', '19:45')).total, 1500);
    assert.equal(pay('2027-03', N('2027-03-01')).rate.lesson, 700); assert.equal(pay('2026-12', N('2027-01-31')).rate, null); }
  { const d = fresh(); D.seed(d, T); const p = D.payroll(d, T.slice(0, 7), { date: T, time: '23:59' }); assert.ok(p.length === 8 && p.every(t => t.rate && t.total === t.items.reduce((a, i) => a + i.amount, 0))); }
  // 管理端帳號：只存雜湊，錯的帳密進不去
  D.addAdmin(db); const adm = D.one(db, 'SELECT * FROM admins');
  assert.match(adm.hash, /^[0-9a-f]{64}$/);
  db.run('UPDATE admins SET hash=?', [await D.hashPassword('測試密碼abc', adm.salt)]);
  assert.equal(await D.checkAdmin(db, adm.username, '測試密碼abc'), true);
  assert.equal(await D.checkAdmin(db, adm.username, '測試密碼abd'), false); assert.equal(await D.checkAdmin(db, 'nobody', '測試密碼abc'), false);
  console.log('全部通過');
}).catch(e => { console.error(e); process.exit(1); });
