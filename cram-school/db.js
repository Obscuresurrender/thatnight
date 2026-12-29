// 資料庫結構、學號、假資料、匯入檢查。瀏覽器與 test.js 共用。
const PUNCHES = `CREATE TABLE punches (                -- 講師打卡，一天可以多筆
  id INTEGER PRIMARY KEY,
  teacher_id INTEGER NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  clock_in TEXT NOT NULL,             -- HH:MM
  clock_out TEXT,                     -- NULL = 還沒打下班卡
  note TEXT                           -- 管理端補登或修改的原因
);`;
const RATES = `CREATE TABLE rates (                  -- 講師鐘點費：從 month 起適用，調薪不影響之前的月份
  teacher_id INTEGER NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  month TEXT NOT NULL,                -- YYYY-MM
  lesson INTEGER NOT NULL CHECK (lesson >= 0), -- 一堂課
  duty INTEGER NOT NULL CHECK (duty >= 0),     -- 一個行政班時段
  PRIMARY KEY (teacher_id, month)
);
PRAGMA user_version = 9;`;
const ADMINS = `CREATE TABLE admins (                 -- 管理端帳號；密碼只存 PBKDF2 雜湊
  username TEXT PRIMARY KEY,
  salt TEXT NOT NULL,
  hash TEXT NOT NULL
);`;
const SCHEMA = `
CREATE TABLE students (
  id TEXT PRIMARY KEY,                -- 學號：入會年份 + 4 碼隨機碼，例如 2026K7M3
  name TEXT NOT NULL,
  gender TEXT,
  birthday TEXT NOT NULL,             -- YYYY-MM-DD
  school TEXT,
  grade TEXT,
  phone TEXT,
  guardian TEXT NOT NULL,
  relation TEXT,
  guardian_phone TEXT NOT NULL,
  address TEXT,
  enroll_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT '在學' CHECK (status IN ('在學','休學','離班')),
  note TEXT
);
CREATE TABLE subjects (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  short TEXT NOT NULL                 -- 班表上的簡稱，例如 數
);
CREATE TABLE teachers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  short TEXT NOT NULL UNIQUE,         -- 班表上的簡稱，例如 成
  phone TEXT,
  note TEXT,
  status TEXT NOT NULL DEFAULT '在職' CHECK (status IN ('在職','離職'))
);
CREATE TABLE teacher_subjects (       -- 老師可以教的科目
  teacher_id INTEGER NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  subject_id INTEGER NOT NULL REFERENCES subjects(id),
  PRIMARY KEY (teacher_id, subject_id)
);
CREATE TABLE plans (                  -- 堂數方案
  lessons INTEGER PRIMARY KEY CHECK (lessons > 0),
  amount INTEGER NOT NULL CHECK (amount >= 0)
);
CREATE TABLE purchases (              -- 帳單：購買堂數的原定學費
  id INTEGER PRIMARY KEY,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  lessons INTEGER NOT NULL CHECK (lessons > 0),
  amount INTEGER NOT NULL CHECK (amount >= 0),
  created TEXT NOT NULL
);
CREATE TABLE installments (           -- 分期：每期的期限與金額，合計等於應收淨額
  purchase_id INTEGER NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
  due_date TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0)
);
CREATE TABLE entries (                -- 帳務異動：每一筆都留紀錄，只能作廢不能刪除
  id INTEGER PRIMARY KEY,
  purchase_id INTEGER NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('收款','早鳥折讓','團報折讓','其他折讓','轉班差額','退費')),
  amount INTEGER NOT NULL,            -- 只有轉班差額可以是負數
  lessons INTEGER NOT NULL DEFAULT 0, -- 轉班或退費增減的堂數
  note TEXT,
  voided TEXT                         -- 作廢原因；NULL = 有效
);
CREATE INDEX entries_bill ON entries(purchase_id);
CREATE INDEX bills_student ON purchases(student_id);
CREATE TABLE requests (               -- 學員選科，等管理端安排
  id INTEGER PRIMARY KEY,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  subject_id INTEGER NOT NULL REFERENCES subjects(id),
  lessons INTEGER CHECK (lessons > 0), -- NULL = 堂數未定
  slots TEXT,                         -- 可上課時段，例如 週一 18:15、週六 13:00
  note TEXT,
  created TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT '待安排' CHECK (status IN ('待安排','已安排','已取消'))
);
CREATE TABLE shifts (                 -- 老師可排課的時段
  teacher_id INTEGER NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  start_time TEXT NOT NULL,
  PRIMARY KEY (teacher_id, date, start_time)
);
CREATE TABLE duties (                 -- 行政班，這個時段不能排課
  teacher_id INTEGER NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  start_time TEXT NOT NULL,
  title TEXT NOT NULL,
  PRIMARY KEY (teacher_id, date, start_time)
);
CREATE TABLE rooms (                  -- 教室或座位區；capacity = 同一時段可以容納幾位老師
  name TEXT PRIMARY KEY,
  capacity INTEGER NOT NULL DEFAULT 1 CHECK (capacity > 0)
);
CREATE TABLE lessons (                -- 一堂課：一位老師，最多兩位學生
  id INTEGER PRIMARY KEY,
  teacher_id INTEGER NOT NULL REFERENCES teachers(id),
  date TEXT NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  room TEXT,
  UNIQUE (teacher_id, date, start_time)
);
CREATE TABLE lesson_students (        -- 兩位學生可以上不同科目
  lesson_id INTEGER NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  subject_id INTEGER NOT NULL REFERENCES subjects(id),
  request_id INTEGER REFERENCES requests(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT '已排' CHECK (status IN ('已排','出席','遲到','請假','缺席')),
  makeup_id INTEGER REFERENCES makeups(id) ON DELETE SET NULL, -- 這個座位是在補哪一次缺課
  free INTEGER NOT NULL DEFAULT 0,    -- 1 = 缺席時已扣過堂數，補課不再扣
  PRIMARY KEY (lesson_id, student_id)
);
CREATE TABLE makeups (                -- 請假、缺席自動產生的待補課
  id INTEGER PRIMARY KEY,
  lesson_id INTEGER NOT NULL,
  student_id TEXT NOT NULL,
  waived TEXT,                        -- 不補課的原因
  UNIQUE (lesson_id, student_id),
  FOREIGN KEY (lesson_id, student_id) REFERENCES lesson_students(lesson_id, student_id) ON DELETE CASCADE
);
CREATE INDEX seats_makeup ON lesson_students(makeup_id);
CREATE VIEW makeup_list AS            -- 狀態由補課座位的點名結果決定，不用手動改
SELECT m.*, l.date, l.start_time, l.teacher_id, x.subject_id, x.status AS reason,
  CASE WHEN m.waived IS NOT NULL THEN '不補課'
    WHEN EXISTS (SELECT 1 FROM lesson_students y WHERE y.makeup_id = m.id AND y.status IN ('出席','遲到')) THEN '已補課'
    WHEN EXISTS (SELECT 1 FROM lesson_students y WHERE y.makeup_id = m.id AND y.status = '已排') THEN '已排補課'
    ELSE '待補課' END AS status
FROM makeups m JOIN lessons l ON l.id = m.lesson_id JOIN lesson_students x ON x.lesson_id = m.lesson_id AND x.student_id = m.student_id;
CREATE TABLE changes (                -- 異動單：代課、調課、補課
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('代課','調課','補課')),
  lesson_id INTEGER REFERENCES lessons(id) ON DELETE SET NULL,
  makeup_id INTEGER REFERENCES makeups(id) ON DELETE SET NULL,
  teacher_id INTEGER NOT NULL,        -- 以下四欄是異動後的內容
  date TEXT NOT NULL,
  start_time TEXT NOT NULL,
  room TEXT,
  who TEXT NOT NULL,                  -- 以下三欄是給人看的紀錄
  before TEXT NOT NULL,
  after TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT '待核准' CHECK (status IN ('待核准','已核准','已退回')),
  created TEXT NOT NULL
);
CREATE TABLE clashes (                -- 系統擋下的衝堂
  id INTEGER PRIMARY KEY,
  date TEXT NOT NULL,
  detail TEXT NOT NULL
);
CREATE TABLE contacts (               -- 親師聯繫與預警跟進
  id INTEGER PRIMARY KEY,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  way TEXT NOT NULL,
  content TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('跟進中','已結案'))
);
CREATE INDEX lessons_date ON lessons(date);
CREATE INDEX seats_student ON lesson_students(student_id);
CREATE TRIGGER one_on_two BEFORE INSERT ON lesson_students
WHEN (SELECT COUNT(*) FROM lesson_students WHERE lesson_id = NEW.lesson_id) >= 2
BEGIN SELECT RAISE(ABORT, '這堂課已經有 2 位學生'); END;
-- 應收淨額 = 原定學費 − 折讓 ± 轉班差額 − 退費；分期時依已收比例開放堂數
CREATE VIEW bills AS
SELECT *, net - received AS due, CASE WHEN received >= net THEN lessons ELSE lessons * received / net END AS released FROM (
  SELECT id, student_id, created, lessons, original, discount, transfer, refund, original - discount + transfer - refund AS net, paid - refund AS received FROM (
    SELECT p.id, p.student_id, p.created, p.amount AS original,
      p.lessons + COALESCE((SELECT SUM(lessons) FROM entries WHERE purchase_id = p.id AND voided IS NULL), 0) AS lessons,
      COALESCE((SELECT SUM(amount) FROM entries WHERE purchase_id = p.id AND voided IS NULL AND kind LIKE '%折讓'), 0) AS discount,
      COALESCE((SELECT SUM(amount) FROM entries WHERE purchase_id = p.id AND voided IS NULL AND kind = '轉班差額'), 0) AS transfer,
      COALESCE((SELECT SUM(amount) FROM entries WHERE purchase_id = p.id AND voided IS NULL AND kind = '退費'), 0) AS refund,
      COALESCE((SELECT SUM(amount) FROM entries WHERE purchase_id = p.id AND voided IS NULL AND kind = '收款'), 0) AS paid
    FROM purchases p));
-- 堂數：出席、遲到、缺席扣 1 堂，請假不扣；available = 還能拿來排課的堂數
CREATE VIEW balances AS
SELECT *, bought - used AS remaining, bought - used - booked AS available FROM (
  SELECT s.id AS student_id,
    (SELECT COALESCE(SUM(released), 0) FROM bills WHERE student_id = s.id) AS bought,
    (SELECT COUNT(*) FROM lesson_students WHERE student_id = s.id AND free = 0 AND status IN ('出席','遲到','缺席')) AS used,
    (SELECT COUNT(*) FROM lesson_students WHERE student_id = s.id AND free = 0 AND status = '已排') AS booked
  FROM students s);
${PUNCHES}
${ADMINS}
${RATES}`;

// 預設管理端帳號（登入後可以在「資料庫」改密碼）
const ADMIN = ['mag7849', 'ad40c5f340a9ba82e00b30fbbd6046bf', '01c752b70fafa489cb479c0da86e155d8e68a38c59998ae3c22e0412a5c4ae78'];
const addAdmin = db => { if (!one(db, 'SELECT 1 FROM admins')) db.run('INSERT INTO admins VALUES (?,?,?)', ADMIN); };
async function hashPassword(password, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const out = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', iterations: 200000, salt: Uint8Array.from(salt.match(/../g), h => parseInt(h, 16)) }, key, 256);
  return hex(new Uint8Array(out));
}
const hex = bytes => [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
async function checkAdmin(db, username, password) {
  const a = one(db, 'SELECT * FROM admins WHERE username=?', [username]);
  return !!a && await hashPassword(password, a.salt) === a.hash;
}
const GRADES = ['小一','小二','小三','小四','小五','小六','國一','國二','國三','高一','高二','高三'];
const pad = n => String(n).padStart(2, '0');
const DAYS = ['週日','週一','週二','週三','週四','週五','週六'];
// 每天的上課時段；要調整就改這裡。PERIODS：代號 → 開始、結束；DAY_CODES：平日與假日各開哪些時段
const HOURS = '平日 14:45–22:00，假日 10:30–18:00';
const PERIODS = { X: ['10:30', '12:00'], Y: ['13:00', '14:30'], Z: ['14:45', '16:15'], A: ['16:30', '18:00'], B: ['18:15', '19:45'], C: ['20:00', '21:30'] };
const DAY_CODES = { weekday: ['Z', 'A', 'B', 'C'], weekend: ['X', 'Y', 'Z', 'A'] };
const codesOf = d => d % 6 ? DAY_CODES.weekday : DAY_CODES.weekend; // d：0 = 週日
const codeAt = start => Object.keys(PERIODS).find(c => PERIODS[c][0] === start);
const mins = t => +t.slice(0, 2) * 60 + +t.slice(3);
const SLOTS = [1, 2, 3, 4, 5, 6, 0].flatMap(d => codesOf(d).map(c => `${DAYS[d]} ${PERIODS[c][0]}`));
const GENDERS = ['男','女','其他'];
// 匯入檔標題 → 資料表欄位，與紙本填寫單的欄位相同
const COLUMNS = { 姓名:'name', 性別:'gender', 出生日期:'birthday', 就讀學校:'school', 年級:'grade', 學生電話:'phone',
  家長姓名:'guardian', 與學生關係:'relation', 家長電話:'guardian_phone', 地址:'address', 入會日期:'enroll_date', 購買堂數:'lessons', 想上科目:'subjects', 可上課時段:'slots', 備註:'note' };
const REQUIRED = ['name','birthday','guardian','guardian_phone','enroll_date'];
const FIELDS = Object.values(COLUMNS).filter(f => !['lessons', 'subjects', 'slots'].includes(f));

const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const weekday = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d).getDay(); };
const addDays = (s, n) => { const [y, m, d] = s.split('-').map(Number); return ymd(new Date(y, m - 1, d + n)); };

function all(db, sql, params = []) {
  const st = db.prepare(sql);
  try { st.bind(params); const out = []; while (st.step()) out.push(st.getAsObject()); return out; }
  finally { st.free(); }
}
const one = (db, sql, params) => all(db, sql, params)[0];
function tx(db, fn) {
  db.run('BEGIN');
  try { const r = fn(); db.run('COMMIT'); return r; } catch (e) { db.run('ROLLBACK'); throw e; }
}

// 32 個字元，去掉容易看錯的 0 O 1 I
const CODE = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
function newStudentId(db, enrollDate) {
  for (;;) {
    const id = enrollDate.slice(0, 4) + [...crypto.getRandomValues(new Uint8Array(4))].map(b => CODE[b & 31]).join('');
    if (!one(db, 'SELECT 1 FROM students WHERE id=?', [id])) return id;
  }
}

// ---- 帳務 ----
// opts: { kind, discount, parts }：折讓種類、金額，分幾期（每 30 天一期，第一期 14 天後）
function buy(db, studentId, lessons, amount, date, { kind, discount = 0, parts = 1 } = {}) {
  db.run('INSERT INTO purchases (student_id,lessons,amount,created) VALUES (?,?,?,?)', [studentId, lessons, amount, date]);
  const id = one(db, 'SELECT last_insert_rowid() id').id;
  if (discount) db.run('INSERT INTO entries (purchase_id,date,kind,amount) VALUES (?,?,?,?)', [id, date, kind, discount]);
  checkBill(db, id);
  splitDue(db, id, parts, addDays(date, 14));
  return id;
}
// 待收金額重新分成 parts 期；已收的部分合成第一筆
function splitDue(db, id, parts, first) {
  const b = one(db, 'SELECT * FROM bills WHERE id=?', [id]), each = Math.floor(b.due / parts);
  if (b.due && !each) throw new Error('待收金額太少，不能分這麼多期');
  db.run('DELETE FROM installments WHERE purchase_id=?', [id]);
  const add = (d, n) => n > 0 && db.run('INSERT INTO installments VALUES (?,?,?)', [id, d, n]);
  add(b.created, b.received);
  for (let k = 0; k < parts; k++) add(addDays(first, 30 * k), each + (k ? 0 : b.due - each * parts));
}
function checkBill(db, id) {
  const b = one(db, 'SELECT b.*, a.available FROM bills b JOIN balances a ON a.student_id=b.student_id WHERE b.id=?', [id]);
  if (b.net < 0) throw new Error('應收淨額不能小於 0，請檢查金額');
  if (b.received < 0) throw new Error('退費不能超過已收金額');
  if (b.received > b.net) throw new Error('已收會超過應收，多收的部分請登記退費');
  if (b.lessons < 0 || b.available < 0) throw new Error('這些堂數已經使用或排課，請先取消排課');
  return b;
}
// 應收淨額改變時調整分期，讓各期合計永遠等於應收淨額。退費從前面已收的期數扣，其他從最後一期調整
function fitDue(db, id, front) {
  const net = one(db, 'SELECT net FROM bills WHERE id=?', [id]).net, list = all(db, 'SELECT rowid r, amount FROM installments WHERE purchase_id=? ORDER BY due_date, rowid', [id]);
  let diff = net - list.reduce((n, x) => n + x.amount, 0);
  if (!front) list.reverse();
  if (diff > 0) list.length ? db.run('UPDATE installments SET amount=amount+? WHERE rowid=?', [diff, list[0].r]) : db.run('INSERT INTO installments VALUES (?,?,?)', [id, addDays(ymd(new Date()), 14), diff]);
  for (const x of list) if (diff < 0) {
    const cut = Math.min(-diff, x.amount); diff += cut;
    cut === x.amount ? db.run('DELETE FROM installments WHERE rowid=?', [x.r]) : db.run('UPDATE installments SET amount=amount-? WHERE rowid=?', [cut, x.r]);
  }
}
function addEntry(db, id, { kind, amount, lessons = 0, note = null, date }) {
  if (!Number.isInteger(amount) || !amount || amount < 0 && kind !== '轉班差額') throw new Error('請填正確的金額');
  if (kind === '收款') {
    const due = one(db, 'SELECT due FROM bills WHERE id=?', [id]).due;
    if (amount > due) throw new Error(`超過待收金額 ${due} 元`);
    if (!note && one(db, "SELECT 1 FROM entries WHERE purchase_id=? AND kind='收款' AND date=? AND amount=? AND voided IS NULL", [id, date, amount])) throw new Error('這天已經收過同樣金額，可能重複入帳。確定是另一筆時，請填備註');
  }
  db.run('INSERT INTO entries (purchase_id,date,kind,amount,lessons,note) VALUES (?,?,?,?,?,?)', [id, date, kind, amount, lessons, note]);
  checkBill(db, id);
  if (kind !== '收款') fitDue(db, id, kind === '退費');
}
function voidEntry(db, entryId, reason) {
  const e = one(db, 'SELECT * FROM entries WHERE id=?', [entryId]);
  db.run('UPDATE entries SET voided=? WHERE id=?', [reason, entryId]);
  checkBill(db, e.purchase_id);
  if (e.kind !== '收款') fitDue(db, e.purchase_id, e.kind === '退費');
}
// 所有帳單，加上逾期金額、下期期限、狀態；open 是由分期算出的待收，用來和 due 對帳
function billList(db, today, studentId) {
  const parts = new Map();
  for (const x of all(db, 'SELECT * FROM installments ORDER BY due_date, rowid')) parts.has(x.purchase_id) ? parts.get(x.purchase_id).push(x) : parts.set(x.purchase_id, [x]);
  return all(db, `SELECT b.*, s.name, s.guardian, s.guardian_phone FROM bills b JOIN students s ON s.id=b.student_id ${studentId ? 'WHERE b.student_id=?' : ''} ORDER BY b.created DESC, b.id DESC`, studentId ? [studentId] : []).map(b => {
    let left = b.received, overdue = 0, next = null, open = 0;
    const list = (parts.get(b.id) || []).map(x => { const got = Math.min(left, x.amount), rest = x.amount - got; left -= got; open += rest; if (rest) { next ||= x.due_date; if (x.due_date < today) overdue += rest; } return { ...x, rest }; });
    return { ...b, parts: list, overdue, next, open, state: !b.due ? '結清' : overdue ? '逾期' : b.received ? '部分已繳' : '未繳' };
  });
}
function request(db, studentId, subjectId, lessons, slots, note, date) {
  db.run('INSERT INTO requests (student_id,subject_id,lessons,slots,note,created) VALUES (?,?,?,?,?,?)', [studentId, subjectId, lessons || null, slots || null, note || null, date]);
}
// extra: { plan: { lessons, amount }, subjectIds, slots }
function addStudent(db, s, extra = {}, today = ymd(new Date())) {
  const id = newStudentId(db, s.enroll_date);
  db.run(`INSERT INTO students (id,${FIELDS}) VALUES (?${',?'.repeat(FIELDS.length)})`, [id, ...FIELDS.map(f => s[f] || null)]);
  if (extra.plan) buy(db, id, extra.plan.lessons, extra.plan.amount, today);
  for (const c of extra.subjectIds || []) request(db, id, c, null, extra.slots, null, today);
  return id;
}

// ---- 排課 ----
const clash = m => Object.assign(new Error(m), { clash: true }); // 衝堂：會記錄到「攔截數」
const dayName = (date, start) => `${date.slice(5).replace('-', '/')} ${codeAt(start) || start}`;
// 時段、老師、學生是否能上這堂課；有問題就丟出錯誤。seats: [{ student_id, subject_id }]
function checkLesson(db, l, seats, lessonId = 0) {
  const code = codeAt(l.start_time), at = [l.date, l.start_time], when = dayName(...at);
  if (!code || !codesOf(weekday(l.date)).includes(code)) throw new Error(`${DAYS[weekday(l.date)]}沒有 ${code || l.start_time} 時段`);
  const t = one(db, 'SELECT * FROM teachers WHERE id=?', [l.teacher_id]);
  if (!t || t.status !== '在職') throw new Error('請選擇在職的老師');
  for (const s of seats) if (!one(db, 'SELECT 1 FROM teacher_subjects WHERE teacher_id=? AND subject_id=?', [t.id, s.subject_id]))
    throw new Error(`${t.name}老師沒有教${one(db, 'SELECT name FROM subjects WHERE id=?', [s.subject_id]).name}`);
  if (!one(db, 'SELECT 1 FROM shifts WHERE teacher_id=? AND date=? AND start_time=?', [t.id, ...at])) throw new Error(`${t.name}老師 ${when} 沒有開放排課，請先到「值班表」設定`);
  if (one(db, 'SELECT 1 FROM duties WHERE teacher_id=? AND date=? AND start_time=?', [t.id, ...at])) throw clash(`${t.name}老師 ${when} 有行政班`);
  if (one(db, 'SELECT 1 FROM lessons WHERE teacher_id=? AND date=? AND start_time=? AND id<>?', [t.id, ...at, lessonId])) throw clash(`${t.name}老師 ${when} 已經有課`);
  for (const s of seats) {
    const c = one(db, `SELECT st.name FROM lessons l JOIN lesson_students x ON x.lesson_id=l.id JOIN students st ON st.id=x.student_id
      WHERE l.date=? AND l.start_time=? AND l.id<>? AND st.id=?`, [...at, lessonId, s.student_id]);
    if (c) throw clash(`${c.name} ${when} 已經有課`);
  }
  if (l.room) {
    const r = one(db, 'SELECT capacity FROM rooms WHERE name=?', [l.room]);
    if (!r) throw new Error(`沒有「${l.room}」這個教室`);
    if (one(db, 'SELECT COUNT(*) n FROM lessons WHERE room=? AND date=? AND start_time=? AND id<>?', [l.room, ...at, lessonId]).n >= r.capacity) throw clash(`${l.room} ${when} 已經額滿`);
  }
}
// 沒指定教室時，找這個時段還有位子的
function pickRoom(db, date, start, lessonId = 0) {
  if (!one(db, 'SELECT 1 FROM rooms')) return null;
  const r = one(db, 'SELECT name FROM rooms r WHERE capacity > (SELECT COUNT(*) FROM lessons WHERE room=r.name AND date=? AND start_time=? AND id<>?) ORDER BY rowid', [date, start, lessonId]);
  if (!r) throw clash(`${dayName(date, start)} 所有教室都額滿`);
  return r.name;
}
// 排一位學生上一堂課；老師這個時段已有一位學生時，自動併成一對二。l: { teacher_id, date, code, room }
function placeStudent(db, l, studentId, subjectId, requestId = null, makeupId = null) {
  const s = one(db, 'SELECT s.name, s.status, b.available FROM students s JOIN balances b ON b.student_id=s.id WHERE s.id=?', [studentId]);
  const [start_time, end_time] = PERIODS[l.code], when = dayName(l.date, start_time);
  if (s.status !== '在學') throw new Error(`${s.name}目前是${s.status}，不能排課`);
  // 補課：這次缺課已經扣過堂數，就不再扣
  const free = makeupId && one(db, `SELECT 1 FROM makeups m JOIN lesson_students x ON (x.lesson_id=m.lesson_id AND x.student_id=m.student_id) OR x.makeup_id=m.id WHERE m.id=? AND x.status='缺席' AND x.free=0`, [makeupId]) ? 1 : 0;
  if (!free && s.available < 1) throw new Error(`${s.name}沒有可用的堂數`);
  const same = one(db, 'SELECT id, (SELECT COUNT(*) FROM lesson_students WHERE lesson_id=lessons.id) n FROM lessons WHERE teacher_id=? AND date=? AND start_time=?', [l.teacher_id, l.date, start_time]);
  if (same && one(db, 'SELECT 1 FROM lesson_students WHERE lesson_id=? AND student_id=?', [same.id, studentId])) throw clash(`${s.name} ${when} 已經排在這堂課`);
  if (same?.n >= 2) throw clash(`${when} 這堂課已經有 2 位學生`);
  checkLesson(db, { ...l, start_time, room: same ? null : l.room }, [{ student_id: studentId, subject_id: subjectId }], same?.id);
  let id = same?.id;
  if (!id) {
    db.run('INSERT INTO lessons (teacher_id,date,start_time,end_time,room) VALUES (?,?,?,?,?)', [l.teacher_id, l.date, start_time, end_time, l.room || pickRoom(db, l.date, start_time)]);
    id = one(db, 'SELECT last_insert_rowid() id').id;
  }
  db.run('INSERT INTO lesson_students (lesson_id,student_id,subject_id,request_id,makeup_id,free) VALUES (?,?,?,?,?,?)', [id, studentId, subjectId, requestId, makeupId, free]);
  return id;
}
// 點名。請假、缺席自動產生待補課；改回出席時一起取消
function roll(db, lessonId, studentId, status) {
  const key = [lessonId, studentId], seat = one(db, 'SELECT * FROM lesson_students WHERE lesson_id=? AND student_id=?', key), m = one(db, 'SELECT id FROM makeups WHERE lesson_id=? AND student_id=?', key);
  db.run('UPDATE lesson_students SET status=? WHERE lesson_id=? AND student_id=?', [status, ...key]);
  if (status === '請假' || status === '缺席') {
    if (!m && !seat.makeup_id) db.run('INSERT INTO makeups (lesson_id,student_id) VALUES (?,?)', key);
    if (m) db.run("UPDATE lesson_students SET free=? WHERE makeup_id=? AND status='已排'", [status === '缺席' ? 1 : 0, m.id]);
  } else if (m) {
    if (one(db, 'SELECT 1 FROM lesson_students WHERE makeup_id=?', [m.id])) throw new Error('這次缺課已經排了補課，請先移出補課');
    db.run('DELETE FROM makeups WHERE id=?', [m.id]);
  }
}
// 補課可用的空位：接下來 days 天內，能教這科、有值班、還沒滿、學生也沒課的老師
function makeupSeats(db, studentId, subjectId, after, days = 21, limit = 12) {
  return all(db, `SELECT * FROM (SELECT h.teacher_id, t.name teacher, h.date, h.start_time, l.room, (SELECT COUNT(*) FROM lesson_students WHERE lesson_id=l.id) n
    FROM shifts h JOIN teachers t ON t.id=h.teacher_id AND t.status='在職' JOIN teacher_subjects ts ON ts.teacher_id=t.id AND ts.subject_id=?1
    LEFT JOIN lessons l ON l.teacher_id=t.id AND l.date=h.date AND l.start_time=h.start_time
    WHERE h.date>?2 AND h.date<=?3 AND NOT EXISTS (SELECT 1 FROM duties d WHERE d.teacher_id=t.id AND d.date=h.date AND d.start_time=h.start_time)
      AND NOT EXISTS (SELECT 1 FROM lessons a JOIN lesson_students b ON b.lesson_id=a.id WHERE a.date=h.date AND a.start_time=h.start_time AND b.student_id=?4))
    WHERE n<2 ORDER BY n DESC, date, start_time LIMIT ?5`, [subjectId, after, addDays(after, days), studentId, limit]);
}
// 能代這堂課的老師：同時段有值班、沒課，而且兩位學生的科目都能教
function substitutes(db, lesson) {
  return all(db, `SELECT t.id, t.name FROM teachers t JOIN shifts h ON h.teacher_id=t.id AND h.date=?1 AND h.start_time=?2 WHERE t.status='在職' AND t.id<>?3
    AND NOT EXISTS (SELECT 1 FROM lessons WHERE teacher_id=t.id AND date=?1 AND start_time=?2) AND NOT EXISTS (SELECT 1 FROM duties WHERE teacher_id=t.id AND date=?1 AND start_time=?2)
    AND NOT EXISTS (SELECT 1 FROM lesson_students x WHERE x.lesson_id=?4 AND x.subject_id NOT IN (SELECT subject_id FROM teacher_subjects WHERE teacher_id=t.id)) ORDER BY t.id`, [lesson.date, lesson.start_time, lesson.teacher_id, lesson.id]);
}
// ---- 異動單 ----
// c: { lesson_id 或 makeup_id, teacher_id, date, code, room, reason }。先試做一次檢查衝堂，approve 時才真的更新課表
function addChange(db, c, today, approve) {
  const start_time = PERIODS[c.code][0], name = id => one(db, 'SELECT name FROM teachers WHERE id=?', [id]).name, text = (t, d, s, r) => `${dayName(d, s)} ${name(t)}老師${r ? ` ${r}` : ''}`;
  let kind = '補課', who, before;
  if (c.makeup_id) {
    const m = one(db, 'SELECT m.*, s.name FROM makeup_list m JOIN students s ON s.id=m.student_id WHERE m.id=?', [c.makeup_id]);
    if (m.status !== '待補課') throw new Error(`這次缺課的狀態是「${m.status}」`);
    who = m.name; before = `${dayName(m.date, m.start_time)} ${m.reason}`;
  } else {
    const l = one(db, 'SELECT * FROM lessons WHERE id=?', [c.lesson_id]), move = l.date !== c.date || l.start_time !== start_time;
    kind = move ? '調課' : '代課';
    if (!move && l.teacher_id === c.teacher_id && (c.room || l.room) === l.room) throw new Error('內容沒有改變');
    if (!move && l.teacher_id === c.teacher_id) kind = '調課'; // 只換教室
    who = one(db, "SELECT GROUP_CONCAT(s.name,'、') w FROM lesson_students x JOIN students s ON s.id=x.student_id WHERE x.lesson_id=?", [l.id]).w; before = text(l.teacher_id, l.date, l.start_time, l.room);
  }
  db.run('INSERT INTO changes (kind,lesson_id,makeup_id,teacher_id,date,start_time,room,who,before,after,reason,created) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    [kind, c.lesson_id || null, c.makeup_id || null, c.teacher_id, c.date, start_time, c.room || null, who, before, text(c.teacher_id, c.date, start_time, c.room), c.reason, today]);
  const id = one(db, 'SELECT last_insert_rowid() id').id;
  if (approve) approveChange(db, id);
  else { db.run('SAVEPOINT try'); try { approveChange(db, id); } finally { db.run('ROLLBACK TO try'); db.run('RELEASE try'); } }
  return id;
}
function approveChange(db, id) {
  const c = one(db, 'SELECT * FROM changes WHERE id=?', [id]), code = codeAt(c.start_time);
  if (c.kind === '補課') {
    const m = one(db, 'SELECT * FROM makeup_list WHERE id=?', [c.makeup_id]);
    if (m?.status !== '待補課') throw new Error('這次缺課已經處理過了');
    placeStudent(db, { ...c, code }, m.student_id, m.subject_id, null, m.id);
  } else {
    if (!c.lesson_id) throw new Error('原本的課已經刪除');
    const seats = all(db, 'SELECT * FROM lesson_students WHERE lesson_id=?', [c.lesson_id]);
    checkLesson(db, c, seats, c.lesson_id);
    db.run('UPDATE lessons SET teacher_id=?,date=?,start_time=?,end_time=?,room=? WHERE id=?', [c.teacher_id, c.date, ...PERIODS[code], c.room || pickRoom(db, c.date, c.start_time, c.lesson_id), c.lesson_id]);
  }
  db.run("UPDATE changes SET status='已核准' WHERE id=?", [id]);
}

// ---- 預警與指標（定義只寫在這裡，畫面和匯出共用）----
const RULES = { streak: 2, highStreak: 3, weeks: 4, rate: 80, backlog: 2, makeupDays: 14 };
// 每位在學學生的風險：Map(學號 → { level, flags, streak, rate, backlog, overdue })
function risks(db, today) {
  const from = addDays(today, -7 * RULES.weeks), out = new Map(), bill = new Map();
  for (const b of billList(db, today)) bill.set(b.student_id, (bill.get(b.student_id) || 0) + b.overdue);
  const back = new Map(all(db, "SELECT student_id, COUNT(*) n, MIN(date) d FROM makeup_list WHERE status='待補課' AND date<=? GROUP BY 1", [today]).map(x => [x.student_id, x])), seats = new Map();
  for (const x of all(db, "SELECT x.student_id, x.status, l.date FROM lesson_students x JOIN lessons l ON l.id=x.lesson_id WHERE x.status<>'已排' AND l.date<=? ORDER BY l.date DESC, l.start_time DESC", [today])) seats.has(x.student_id) ? seats.get(x.student_id).push(x) : seats.set(x.student_id, [x]);
  for (const s of all(db, "SELECT id, name, grade, guardian, guardian_phone FROM students WHERE status='在學' ORDER BY id")) {
    const list = seats.get(s.id) || [], came = x => x.status === '出席' || x.status === '遲到', n = list.findIndex(came), streak = n < 0 ? list.length : n;
    const recent = list.filter(x => x.date >= from), rate = recent.length ? Math.round(100 * recent.filter(came).length / recent.length) : null, b = back.get(s.id), overdue = bill.get(s.id) || 0, flags = [];
    if (streak >= RULES.streak) flags.push(`連續缺課 ${streak} 次`);
    if (recent.length >= 3 && rate < RULES.rate) flags.push(`近四週出席率 ${rate}%`);
    if (b && (b.n >= RULES.backlog || b.d < addDays(today, -RULES.makeupDays))) flags.push(`待補課 ${b.n} 次`);
    if (overdue) flags.push(`逾期欠費 ${overdue} 元`);
    out.set(s.id, { ...s, streak, rate, backlog: b?.n || 0, overdue, flags, level: streak >= RULES.highStreak || flags.length >= 2 ? '高風險' : flags.length ? '觀察' : '正常' });
  }
  return out;
}
const KPIS = [
  ['續報率', '本期續報舊生 ÷ 前期可續報人數', '前期可續報：本期開始前已有帳單的學生。續報：本期又建立新帳單'],
  ['流失風險學生佔比', '（觀察＋高風險學生）÷ 在籍人數', '以今天的狀態計算；在籍是狀態為「在學」的學生'],
  ['實質收繳率', '已實收總額 ÷ 調整後應收淨額', '到期末為止的所有帳單；退費同時從已收和應收扣除'],
  ['出席與補課完成率', '（實到＋已補課）÷ 應到總課次', '本期已點名的課次，不含補課本身；遲到算實到']];
function kpis(db, from, to, today) {
  const n = (sql, p) => one(db, sql, p).n || 0, r = [...risks(db, today).values()], risky = r.filter(x => x.level !== '正常').length;
  const old = n('SELECT COUNT(DISTINCT student_id) n FROM purchases WHERE created<?', [from]), again = n('SELECT COUNT(DISTINCT student_id) n FROM purchases p WHERE created BETWEEN ?1 AND ?2 AND EXISTS (SELECT 1 FROM purchases o WHERE o.student_id=p.student_id AND o.created<?1)', [from, to]);
  const money = one(db, 'SELECT COALESCE(SUM(net),0) net, COALESCE(SUM(received),0) got FROM bills WHERE created<=?', [to]);
  const seat = one(db, `SELECT COUNT(*) total, COALESCE(SUM(x.status IN ('出席','遲到')),0) came, COALESCE(SUM(EXISTS (SELECT 1 FROM makeup_list m WHERE m.lesson_id=x.lesson_id AND m.student_id=x.student_id AND m.status='已補課')),0) made
    FROM lesson_students x JOIN lessons l ON l.id=x.lesson_id WHERE x.makeup_id IS NULL AND x.status<>'已排' AND l.date BETWEEN ? AND ?`, [from, to]);
  return [[again, old], [risky, r.length], [money.got, money.net], [seat.came + seat.made, seat.total]];
}

// 設定老師某一週的可排時段，並套用到之後共 weeks 週。slots: ['週一 16:30', …]；monday 是第一週的週一
function setShifts(db, teacherId, monday, slots, weeks = 1) {
  for (let w = 0; w < weeks; w++) {
    const from = addDays(monday, 7 * w), to = addDays(from, 6);
    db.run('DELETE FROM shifts WHERE teacher_id=? AND date BETWEEN ? AND ?', [teacherId, from, to]);
    for (const s of slots) { const [d, start] = s.split(' '); db.run('INSERT INTO shifts VALUES (?,?,?)', [teacherId, addDays(from, (DAYS.indexOf(d) + 6) % 7), start]); }
    const lost = one(db, `SELECT date, start_time FROM (SELECT teacher_id,date,start_time FROM lessons UNION SELECT teacher_id,date,start_time FROM duties) l
      WHERE teacher_id=? AND date BETWEEN ? AND ? AND NOT EXISTS (SELECT 1 FROM shifts s WHERE s.teacher_id=l.teacher_id AND s.date=l.date AND s.start_time=l.start_time)`, [teacherId, from, to]);
    if (lost) throw new Error(`${dayName(lost.date, lost.start_time)} 已經有課或行政班，不能取消這個時段`);
  }
}
// 讀取值班表後寫入：已經有課或行政班的時段一定保留，回傳被保留的時段
function saveDuty(db, teacherId, monday, slots) {
  const must = all(db, 'SELECT date,start_time FROM lessons WHERE teacher_id=?1 AND date BETWEEN ?2 AND ?3 UNION SELECT date,start_time FROM duties WHERE teacher_id=?1 AND date BETWEEN ?2 AND ?3', [teacherId, monday, addDays(monday, 6)])
    .map(x => `${DAYS[weekday(x.date)]} ${x.start_time}`).filter(s => !slots.includes(s));
  setShifts(db, teacherId, monday, [...slots, ...must]);
  return must;
}
// Excel 值班表：標題「老師、週一…週日」，格子填時段代號，例如 ABC
function parseDuty(db, rows) {
  const clean = v => String(v ?? '').replace(/\s/g, ''), h = rows.findIndex(r => r.some(c => /^(老師|講師|姓名)$/.test(clean(c))));
  if (h < 0) throw new Error('找不到標題列。請使用值班表範本，並保留「老師」和「週一」到「週日」的標題。');
  const who = rows[h].findIndex(c => /^(老師|講師|姓名)$/.test(clean(c))), cols = rows[h].map(c => DAYS.indexOf(clean(c).replace(/^星期/, '週')));
  if (!cols.some(d => d >= 0)) throw new Error('標題列沒有「週一」到「週日」。');
  return rows.slice(h + 1).filter(r => clean(r[who])).map(r => {
    const name = clean(r[who]), t = one(db, "SELECT id,name FROM teachers WHERE status='在職' AND (name=?1 OR short=?1)", [name]), errors = t ? [] : [`沒有「${name}」這位在職老師`], slots = [];
    cols.forEach((d, i) => { if (d >= 0) for (const c of clean(r[i]).toUpperCase().replace(/[、,，-]/g, '')) codesOf(d).includes(c) ? slots.push(`${DAYS[d]} ${PERIODS[c][0]}`) : errors.push(`${DAYS[d]}沒有 ${c} 時段`); });
    return { id: t?.id, name: t?.name || name, slots: [...new Set(slots)], errors };
  });
}
// 某位老師某天的應到、應離、打卡與狀態。now: { date, time }
function dayPunch(db, teacherId, date, now) {
  const at = all(db, 'SELECT start_time FROM lessons WHERE teacher_id=?1 AND date=?2 UNION SELECT start_time FROM duties WHERE teacher_id=?1 AND date=?2 ORDER BY 1', [teacherId, date]).map(x => x.start_time);
  const from = at[0], to = at.length ? PERIODS[codeAt(at.at(-1))]?.[1] : undefined, list = all(db, 'SELECT * FROM punches WHERE teacher_id=? AND date=? ORDER BY clock_in,id', [teacherId, date]);
  const open = list.find(p => !p.clock_out), past = t => date < now.date || date === now.date && now.time > t, state = [];
  if (!list.length) state.push(!from ? '沒有排課' : past(from) ? '未打卡' : '還沒到時間');
  else {
    const late = from ? mins(list[0].clock_in) - mins(from) : 0, last = list.at(-1).clock_out;
    if (late > 0) state.push(`遲到 ${late} 分`);
    if (open) state.push(date < now.date ? '忘記打下班卡' : '上班中');
    else if (to && last < to) state.push(date === now.date && !past(to) ? '已離開' : `早退 ${mins(to) - mins(last)} 分`);
    if (!state.length) state.push(from ? '準時' : '已打卡');
  }
  return { from, to, list, open, state, bad: state.some(s => /遲到|早退|未打卡|忘記/.test(s)), minutes: list.reduce((n, p) => n + (p.clock_out ? mins(p.clock_out) - mins(p.clock_in) : 0), 0) };
}
// 某個月每位老師的薪水。授課堂數 = 點過名而且不是全部請假的課；行政班時段結束後才算。now: { date, time }
function payroll(db, month, now) {
  const past = (d, t) => d < now.date || d === now.date && t <= now.time;
  const lessons = all(db, `SELECT l.teacher_id t, l.date, l.start_time, l.end_time,
      SUM(x.status IN ('出席','遲到','缺席')) taught, SUM(x.status='已排') unmarked, GROUP_CONCAT(s.name || ' ' || sb.name || CASE x.status WHEN '請假' THEN '（請假）' WHEN '缺席' THEN '（缺席）' ELSE '' END, '、') what,
      EXISTS (SELECT 1 FROM changes c WHERE c.lesson_id=l.id AND c.kind='代課' AND c.status='已核准' AND c.teacher_id=l.teacher_id) sub
    FROM lessons l JOIN lesson_students x ON x.lesson_id=l.id JOIN students s ON s.id=x.student_id JOIN subjects sb ON sb.id=x.subject_id WHERE l.date LIKE ? GROUP BY l.id`, [month + '%']);
  const duties = all(db, 'SELECT teacher_id t, date, start_time, title what FROM duties WHERE date LIKE ?', [month + '%']).filter(d => past(d.date, PERIODS[codeAt(d.start_time)][1]));
  return all(db, 'SELECT id, name, status FROM teachers ORDER BY id').map(t => {
    const rate = one(db, 'SELECT * FROM rates WHERE teacher_id=? AND month<=? ORDER BY month DESC LIMIT 1', [t.id, month]) || null;
    const ls = lessons.filter(l => l.t === t.id), done = ls.filter(l => l.taught), ds = duties.filter(d => d.t === t.id);
    const items = [...done.map(l => ({ ...l, kind: l.sub ? '代課' : '授課', amount: rate?.lesson })), ...ds.map(d => ({ ...d, kind: '行政班', amount: rate?.duty }))].sort((a, b) => (a.date + a.start_time).localeCompare(b.date + b.start_time));
    return { ...t, rate, items, lessons: done.length, sub: done.filter(l => l.sub).length, duties: ds.length,
      unmarked: ls.filter(l => !l.taught && l.unmarked && past(l.date, l.end_time)).length,
      noPunch: [...new Set(items.map(i => i.date))].filter(d => dayPunch(db, t.id, d, now).state.some(s => /未打卡|忘記/.test(s))).length,
      total: rate && done.length * rate.lesson + ds.length * rate.duty };
  }).filter(t => t.status === '在職' || t.items.length || t.unmarked);
}
// 示範用的鐘點費，只給虛構的示範老師
function demoRates(db) {
  db.run("INSERT INTO rates SELECT id, COALESCE((SELECT substr(MIN(date),1,7) FROM lessons), ?), 600 + 50 * (id % 4), 300 FROM teachers WHERE phone LIKE '09000002%'", [ymd(new Date()).slice(0, 7)]);
}
// 第 8 → 9 版：只多了鐘點費
function addRates(db) { db.run(RATES); demoRates(db); }
// 符合選科的空位：學員勾選的時段內，教這科、有開放、還沒滿的老師。已有一位學生的排前面
function openSeats(db, r, today) {
  return (r.slots || '').split('、').filter(Boolean).flatMap(slot => {
    const [d, start] = slot.split(' '), date = addDays(today, (DAYS.indexOf(d) - weekday(today) + 7) % 7 || 7);
    if (one(db, 'SELECT 1 FROM lessons l JOIN lesson_students x ON x.lesson_id=l.id WHERE l.date=? AND l.start_time=? AND x.student_id=?', [date, start, r.student_id])) return [];
    return all(db, `SELECT * FROM (SELECT t.id teacher_id, t.name teacher, h.date, h.start_time, l.room,
        (SELECT COUNT(*) FROM lesson_students WHERE lesson_id=l.id) n, (SELECT s.name || ' ' || COALESCE(s.grade,'') FROM lesson_students x JOIN students s ON s.id=x.student_id WHERE x.lesson_id=l.id) mate
      FROM shifts h JOIN teachers t ON t.id=h.teacher_id AND t.status='在職' JOIN teacher_subjects ts ON ts.teacher_id=t.id AND ts.subject_id=?
      LEFT JOIN lessons l ON l.teacher_id=t.id AND l.date=h.date AND l.start_time=h.start_time
      WHERE h.date=? AND h.start_time=? AND NOT EXISTS (SELECT 1 FROM duties d WHERE d.teacher_id=t.id AND d.date=h.date AND d.start_time=h.start_time)) WHERE n<2`, [r.subject_id, date, start]);
  }).sort((a, b) => b.n - a.n || (a.date < b.date ? -1 : 1));
}
// 依選科每週排一堂，共 weeks 堂
function arrange(db, requestId, l, weeks) {
  const r = one(db, 'SELECT * FROM requests WHERE id=?', [requestId]);
  for (let k = 0; k < weeks; k++) placeStudent(db, { ...l, date: addDays(l.date, 7 * k) }, r.student_id, r.subject_id, requestId);
  const done = one(db, 'SELECT COUNT(*) n FROM lesson_students WHERE request_id=?', [requestId]).n;
  if (!r.lessons || done >= r.lessons) db.run("UPDATE requests SET status='已安排' WHERE id=?", [requestId]);
}
// 取消座位（where 篩選 lesson_students），選科退回待安排，沒有學生的課一起刪除
function unseat(db, where, params) {
  db.run(`UPDATE requests SET status='待安排' WHERE status='已安排' AND id IN (SELECT request_id FROM lesson_students WHERE ${where})`, params);
  db.run(`DELETE FROM lesson_students WHERE ${where}`, params);
  const n = db.getRowsModified();
  db.run('DELETE FROM lessons WHERE id NOT IN (SELECT lesson_id FROM lesson_students)');
  return n;
}

// 把第 2 到 4 版的資料搬進新的空資料庫：時段換成目前的代號時段，科目改記在學生座位上
function convert(from, db) {
  const old = { '16:15': 0, '18:00': 1, '19:45': 2, '20:00': 2 }, words = { 上午: ['X'], 下午: ['Y', 'Z', 'A'], 晚上: ['B', 'C'] };
  const target = (d, start) => start in old ? PERIODS[(d % 6 ? ['A', 'B', 'C'] : ['Y', 'Z', 'A'])[old[start]]][0] : start;
  const copy = (t, map = r => r) => { for (const r of all(from, `SELECT * FROM ${t}`)) { const v = map(r); db.run(`INSERT INTO ${t} (${Object.keys(v)}) VALUES (${Object.keys(v).map(() => '?')})`, Object.values(v)); } };
  const used = new Set(), short = n => { let s = n.slice(-1); for (let i = 2; used.has(s); i++) s = i <= n.length ? n.slice(-i) : n + i; used.add(s); return s; };
  copy('students'); copy('subjects', r => ({ ...r, short: r.name === '理化' ? '理' : r.name[0] })); copy('teachers', r => ({ ...r, short: short(r.name) }));
  copy('teacher_subjects'); copy('plans'); oldBills(from, db);
  copy('requests', r => ({ ...r, slots: [...new Set((r.slots || '').split('、').filter(Boolean).flatMap(x => {
    const day = x.slice(0, 2), d = DAYS.indexOf(day), w = x.slice(2).trim();
    return (words[w] ? words[w].filter(c => codesOf(d).includes(c)).map(c => PERIODS[c][0]) : [target(d, w)]).map(t => `${day} ${t}`);
  }))].join('、') || null }));
  for (const { subject_id, ...l } of all(from, 'SELECT * FROM lessons ORDER BY date, start_time')) {
    const seats = all(from, 'SELECT * FROM lesson_students WHERE lesson_id=?', [l.id]), want = mins(target(weekday(l.date), l.start_time)), far = c => Math.abs(mins(PERIODS[c][0]) - want);
    const code = [...codesOf(weekday(l.date))].sort((a, b) => far(a) - far(b)).find(c => !one(db, `SELECT 1 FROM lessons l LEFT JOIN lesson_students x ON x.lesson_id=l.id WHERE l.date=? AND l.start_time=?
      AND (l.teacher_id=? OR x.student_id IN (${seats.map(() => '?')}))`, [l.date, PERIODS[c][0], l.teacher_id, ...seats.map(s => s.student_id)]));
    if (!code) continue; // 當天沒有空的時段：不搬這堂，堂數退回
    db.run('INSERT INTO lessons (id,teacher_id,date,start_time,end_time,room) VALUES (?,?,?,?,?,?)', [l.id, l.teacher_id, l.date, ...PERIODS[code], l.room]);
    db.run('INSERT INTO shifts VALUES (?,?,?)', [l.teacher_id, l.date, PERIODS[code][0]]);
    for (const s of seats) db.run('INSERT INTO lesson_students (lesson_id,student_id,subject_id,request_id,status) VALUES (?,?,?,?,?)', [l.id, s.student_id, subject_id, s.request_id, s.status]);
  }
  oldRooms(db); demoRates(db);
}
// 舊帳單只有期限和繳費日：換成一期，已繳的補一筆收款
function oldBills(from, db) {
  for (const p of all(from, 'SELECT * FROM purchases')) {
    db.run('INSERT INTO purchases VALUES (?,?,?,?,?)', [p.id, p.student_id, p.lessons, p.amount, addDays(p.due_date, -14)]);
    if (p.amount) db.run('INSERT INTO installments VALUES (?,?,?)', [p.id, p.due_date, p.amount]);
    if (p.paid_date && p.amount) db.run("INSERT INTO entries (purchase_id,date,kind,amount) VALUES (?,?,'收款',?)", [p.id, p.paid_date, p.amount]);
  }
}
// 舊資料的座位區是自由填寫：建成教室，容量取實際同時使用過的最大數量；最近四週的缺課補上待補課
function oldRooms(db, today = ymd(new Date())) {
  db.run("INSERT INTO rooms SELECT room, MAX(n) FROM (SELECT room, COUNT(*) n FROM lessons WHERE room IS NOT NULL AND room<>'' GROUP BY room, date, start_time) GROUP BY room");
  db.run("INSERT INTO makeups (lesson_id,student_id) SELECT x.lesson_id, x.student_id FROM lesson_students x JOIN lessons l ON l.id=x.lesson_id WHERE x.status IN ('請假','缺席') AND l.date>=?", [addDays(today, -28)]);
}
// 第 5 到 7 版 → 目前版本
function upgrade(from, db) {
  const has = new Set(all(from, "SELECT name FROM sqlite_master WHERE type='table'").map(x => x.name));
  for (const t of ['students', 'subjects', 'teachers', 'teacher_subjects', 'plans', 'requests', 'shifts', 'duties', 'lessons', 'lesson_students', 'punches', 'admins']) if (has.has(t))
    for (const r of all(from, `SELECT * FROM ${t}`)) db.run(`INSERT INTO ${t} (${Object.keys(r)}) VALUES (${Object.keys(r).map(() => '?')})`, Object.values(r));
  oldBills(from, db); oldRooms(db); demoRates(db);
}

// 接受 2012-03-05、2012/3/5、民國 101/3/5、Excel 日期；無效回傳 null
function parseDate(v) {
  if (v instanceof Date) return isNaN(v) ? null : v.toISOString().slice(0, 10); // Excel 日期以 UTC 午夜表示
  const m = /^(\d{2,4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/.exec(String(v).replace(/\s/g, ''));
  if (!m) return null;
  let [y, mo, d] = m.slice(1).map(Number);
  if (y < 200) y += 1911;
  const dt = new Date(y, mo - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d ? ymd(dt) : null;
}
function parsePhone(v) {
  const s = String(v).replace(/[\s()-]/g, '');
  return /^9\d{8}$/.test(s) ? '0' + s : s; // Excel 會吃掉手機號碼開頭的 0
}

// 支援引號內的逗號、換行與 "" 跳脫
function parseCSV(text) {
  const rows = [[]]; let cell = '', q = false;
  text = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c !== '"') cell += c; else if (text[i + 1] === '"') { cell += c; i++; } else q = false; }
    else if (c === '"') q = true;
    else if (c === ',') { rows.at(-1).push(cell); cell = ''; }
    else if (c === '\n') { rows.at(-1).push(cell); cell = ''; rows.push([]); }
    else if (c !== '\r') cell += c;
  }
  rows.at(-1).push(cell);
  return rows;
}

// 「週一18：15」「週一 B」都視為 週一 18:15
function slotOf(text) {
  const t = text.replace(/\s/g, '').replace('：', ':').toUpperCase(), start = PERIODS[t.slice(2)]?.[0] || t.slice(2);
  return SLOTS.find(s => s === `${t.slice(0, 2)} ${start}`);
}
// 可填寫的 PDF：欄位名稱就是 COLUMNS 的標題，日期拆成 _年 _月 _日，勾選是 標題_選項。values: { 名稱: 文字或 true }
function formRow(values) {
  return Object.keys(COLUMNS).map(t => {
    if (values[t]) return String(values[t]).trim();
    const ymd = ['年', '月', '日'].map(k => String(values[`${t}_${k}`] ?? '').trim());
    if (ymd.some(Boolean)) return ymd.join('/');
    return Object.keys(values).filter(k => k.startsWith(t + '_') && values[k] === true).map(k => k.slice(t.length + 1)).join('、');
  });
}
// 只有文字的 PDF：依位置把文字歸到左邊的標題。items: [{ x, y, w, str }]，y 由上往下；讀不出來回傳 null
const RADICALS = { '⺠': '民', '⻁': '虎', '⻄': '西', '⻑': '長', '⻘': '青', '⻝': '食', '⻣': '骨', '⻤': '鬼', '⻩': '黃' }; // 有些 PDF 會把字存成部首，NFKC 沒有轉換這幾個
function textRow(items) {
  const runs = []; // 有些 PDF 一個字一段，先把同一行緊鄰的接起來
  for (const i of [...items].sort((a, b) => Math.abs(a.y - b.y) > 2 ? a.y - b.y : a.x - b.x)) {
    const p = runs.at(-1), gap = p && i.x - p.x - p.w, str = i.str.normalize('NFKC').replace(/[⺀-⻳]/g, c => RADICALS[c] || c);
    if (p && Math.abs(p.y - i.y) <= 2 && gap > -3 && gap < 3.5) { p.str += str; p.w = i.x + i.w - p.x; } else runs.push({ ...i, str });
  }
  const bare = s => s.replace(/[\s*＊:：]/g, ''), heads = [], rest = [], ON = '☑☒■✔✓✅', near = 6;
  for (const i of runs.filter(i => /[^\s*]/.test(i.str))) {
    const [, a, b] = i.str.match(/^([^:：]*)[:：]?([\s\S]*)$/), t = bare(i.str) in COLUMNS ? bare(i.str) : bare(a) in COLUMNS && /[:：]/.test(i.str) ? bare(a) : null;
    if (t) { heads.push({ ...i, t }); if (bare(i.str) !== t) rest.push({ ...i, x: i.x + .1, str: b }); } else if (/^個人資料使用說明/.test(bare(i.str))) heads.push({ ...i, t: '' }); else rest.push(i);
  }
  if (new Set(heads.map(h => h.t).filter(Boolean)).size < 4) return null;
  const end = h => Math.min(Infinity, ...heads.filter(k => k.y > h.y + near && k.x < h.x + 20).map(k => k.y)), cell = {};
  for (const i of rest) { const h = heads.filter(h => h.x < i.x && i.y >= h.y - near && i.y < end(h) - near).sort((a, b) => b.x - a.x)[0]; if (h?.t) (cell[h.t] ||= []).push(i); }
  const row = Object.keys(COLUMNS).map(t => {
    const list = (cell[t] || []).sort((a, b) => Math.abs(a.y - b.y) > near ? a.y - b.y : a.x - b.x), s = list.map(i => i.str).join(' ').replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
    if (/日期$/.test(t)) return /\d/.test(s) ? s.replace(/\s/g, '') : '';
    if (!new RegExp(`[□☐${ON}]`).test(s)) return s;
    if (t !== '可上課時段') return [...s.matchAll(new RegExp(`[${ON}]\\s*([^\\s□☐${ON}]+)`, 'g'))].map(m => m[1]).join('、');
    let time = ''; const out = [];
    for (const m of s.matchAll(new RegExp(`(\\d\\d:\\d\\d)\\D{1,5}\\d\\d:\\d\\d|[${ON}]\\s*(週.)`, 'g'))) m[1] ? time = m[1] : out.push(`${m[2]} ${time}`);
    return out.join('、');
  });
  return row[0] || row[2] || row[6] ? row : null; // 姓名、生日、家長都沒有：當成空白或手寫
}
// 二維陣列 → [{ line, data, extra, errors }]，不寫入資料庫
function checkImport(db, rows, today = ymd(new Date())) {
  const clean = v => String(v ?? '').replace(/[\s*＊]/g, '');
  const h = rows.findIndex(r => r.some(c => clean(c) === '姓名') && r.some(c => clean(c) === '出生日期'));
  if (h < 0) throw new Error('找不到標題列。請使用匯入範本，並保留「姓名」「出生日期」等標題。');
  const heads = rows[h].map(c => COLUMNS[clean(c)]);
  const missing = Object.entries(COLUMNS).filter(([, f]) => REQUIRED.includes(f) && !heads.includes(f)).map(([t]) => t);
  if (missing.length) throw new Error(`缺少必填欄位：${missing.join('、')}`);
  const subjects = new Map(all(db, 'SELECT id,name FROM subjects').map(c => [c.name, c.id]));
  const plans = all(db, 'SELECT * FROM plans ORDER BY lessons');
  const split = v => String(v ?? '').split(/[、,，;；\n]/).map(s => s.trim()).filter(Boolean);
  const seen = new Set(all(db, 'SELECT name,birthday FROM students').map(s => s.name + s.birthday));
  const title = f => Object.keys(COLUMNS).find(k => COLUMNS[k] === f);
  const out = [];
  rows.slice(h + 1).forEach((r, i) => {
    if (r.every(c => clean(c) === '')) return;
    const raw = {}, data = {}, errors = [];
    heads.forEach((f, j) => { if (f) raw[f] = r[j] ?? ''; });
    for (const f of FIELDS) data[f] = String(raw[f] ?? '').trim();
    for (const f of REQUIRED) if (!data[f]) errors.push(`沒有填${title(f)}`);
    for (const f of ['birthday', 'enroll_date']) if (data[f]) {
      const d = parseDate(raw[f]);
      if (!d) errors.push(`${title(f)}「${data[f]}」不是有效日期`);
      else if (d < '1950' || d > (f === 'birthday' ? today : addDays(today, 366))) errors.push(`${title(f)} ${d} 不合理`);
      else data[f] = d;
    }
    for (const f of ['phone', 'guardian_phone']) if (data[f]) {
      data[f] = parsePhone(data[f]);
      if (!/^0\d{7,9}(#\d+)?$/.test(data[f])) errors.push(`${title(f)}「${data[f]}」格式不對`);
    }
    if (data.gender && !GENDERS.includes(data.gender)) errors.push('性別請填男、女或其他');
    if (data.grade && !GRADES.includes(data.grade)) errors.push(`年級「${data.grade}」請改成小一到高三`);
    const extra = { subjectIds: [], slots: '' }, want = String(raw.lessons ?? '').replace(/[\s堂]/g, '');
    if (want) {
      extra.plan = plans.find(p => p.lessons === Number(want));
      if (!extra.plan) errors.push(`沒有 ${want} 堂的方案，可填 ${plans.map(p => p.lessons).join('、')}`);
    }
    for (const n of split(raw.subjects)) subjects.has(n) ? extra.subjectIds.push(subjects.get(n)) : errors.push(`沒有「${n}」這個科目`);
    const picked = split(raw.slots).map(n => slotOf(n) || (errors.push(`時段「${n}」請寫成像「週一 18:15」或「週一 B」，平日有 ${DAY_CODES.weekday.map(c => PERIODS[c][0]).join('、')}，假日有 ${DAY_CODES.weekend.map(c => PERIODS[c][0]).join('、')}`), n));
    extra.slots = picked.join('、');
    if (!errors.length) {
      const key = data.name + data.birthday;
      if (seen.has(key)) errors.push('同名同生日的學生已存在'); else seen.add(key);
    }
    out.push({ line: h + 2 + i, data, extra, errors });
  });
  return out;
}

// 假資料：姓名、學校、電話、地址都是虛構
function seed(db, today = ymd(new Date())) {
  const subjects = [['國文','國'],['英文','英'],['數學','數'],['自然','自'],['社會','社'],['理化','理']];
  const teachers = [['京默成','成',[2,3,4]], ['林書瑤','瑤',[2,1]], ['陳柏安','安',[3,4,6]], ['周雅文','文',[1,5]], ['吳浩宇','宇',[3,2]], ['何思齊','齊',[3,6]], ['許芳儀','儀',[2,1,5]], ['鄭凱翔','翔',[3,6,2]]];
  const names = ['王品睿','陳芷晴','林柏宇','張語恩','黃子軒','李沛珊','吳承翰','劉思妤','蔡宗翰','楊雅筑','許家瑋','鄭羽彤','謝冠廷','洪詩涵','郭彥廷','邱于庭','曾俊傑','廖心瑜','賴建宏','徐婉婷',
    '周明哲','葉佳蓉','蘇柏翰','莊欣怡','江宥廷','何雨潔','羅子翔','高詠晴','潘睿哲','簡佩君','朱哲維','鍾依庭','彭浩然','游采潔','詹智凱','胡靜宜','施宇辰','沈若彤','余家豪','趙敏慧'];
  const monday = addDays(today, -((weekday(today) + 6) % 7)), first = addDays(monday, -28), PAUSED = 23;
  tx(db, () => {
    for (const v of subjects) db.run('INSERT INTO subjects (name,short) VALUES (?,?)', v);
    for (const p of [[10, 9000], [20, 17000], [40, 32000]]) db.run('INSERT INTO plans VALUES (?,?)', p);
    for (const r of 'ABCDEFGH') db.run('INSERT INTO rooms (name) VALUES (?)', [r + '區']);
    const open = teachers.map(([name, short, can], t) => {
      db.run('INSERT INTO teachers (name,short,phone) VALUES (?,?,?)', [name, short, `09000002${pad(t)}`]);
      for (const c of can) db.run('INSERT INTO teacher_subjects VALUES (?,?)', [t + 1, c]);
      const codes = d => d === 0 ? (t % 2 ? '' : 'XYZ') : d === 6 ? (t % 4 === 3 ? 'XY' : 'XYZA') : (t + d) % 4 === 0 ? '' : (d === 3 && t % 3 === 0 ? 'Z' : '') + ((t + d) % 3 ? 'ABC' : 'BC');
      const mine = [1, 2, 3, 4, 5, 6, 0].flatMap(d => [...codes(d)].map(c => `${DAYS[d]} ${PERIODS[c][0]}`));
      setShifts(db, t + 1, first, mine, 13);
      return new Set(mine);
    });
    // 行政班：[老師, 星期, 時段, 名稱]，時段需在可排時段內
    const duty = [[8, 1, 'A', '行政'], [8, 2, 'A', '行政＋開門'], [7, 0, 'Y', '行政']].filter(([t, d, c]) => open[t - 1].delete(`${DAYS[d]} ${PERIODS[c][0]}`));
    for (const [t, d, c, title] of duty) for (let w = 0; w < 13; w++) db.run('INSERT INTO duties VALUES (?,?,?,?)', [t, addDays(first, 7 * w + (d + 6) % 7), PERIODS[c][0], title]);
    const price = { 10: 9000, 20: 17000, 40: 32000 }, grade = i => 3 + i % 9, twice = i => i % 4 !== 1, big = i => i % 8 === 4;
    const ids = names.map((name, i) => {
      const g = grade(i), n = big(i) ? 40 : twice(i) ? 20 : 10;               // g：年級索引
      const id = addStudent(db, { name, gender: i % 2 ? '女' : '男', birthday: `${2020 - g}-${pad(1 + i % 8)}-${pad(1 + i % 28)}`, school: `示範${g < 6 ? '國小' : g < 9 ? '國中' : '高中'}`, grade: GRADES[g],
        phone: g < 6 ? '' : `0900000${pad(i)}1`, guardian: name[0] + (i % 3 ? '媽媽' : '爸爸'), relation: i % 3 ? '母' : '父', guardian_phone: `0900000${pad(i)}2`, address: `示範市測試路 ${i + 1} 號`,
        enroll_date: `${2024 + i % 3}-${pad([2, 7, 9][i % 3])}-${pad(1 + i % 28)}` });
      const bill = buy(db, id, n, price[n], addDays(today, -40), i % 5 === 2 ? { kind: '早鳥折讓', discount: 500 } : i % 9 === 3 ? { kind: '團報折讓', discount: 1000 } : {});
      addEntry(db, bill, { kind: '收款', amount: one(db, 'SELECT due FROM bills WHERE id=?', [bill]).due, date: addDays(today, -38 + i % 6), note: '匯款' });
      return id;
    });
    // 每週固定課：先補滿只有一位學生的課，沒有才開新課
    const plan = new Map(), solo = new Set(); // solo：留一個空位當示範
    names.forEach((_, i) => {
      const g = grade(i), days = new Set();
      const allowed = SLOTS.filter(s => { const c = codeAt(s.slice(3)), end = /^週[六日]/.test(s); return g < 6 ? c === 'A' || end : end ? (i + c.charCodeAt()) % 3 === 0 : 'BC'.includes(c); });
      for (let k = 0; k < (i === PAUSED ? 0 : twice(i) ? 2 : 1); k++) {
        const sub = (g < 6 ? [3, 1, 2, 4] : g < 9 ? [3, 2, 6, 1, 5] : [3, 2, 6])[(i + k * 2 + (i >> 2)) % (g < 6 ? 4 : g < 9 ? 5 : 3)];
        const can = t => teachers[t][2].includes(sub), free = s => !days.has(s.slice(0, 2));
        const order = allowed.map((_, j) => allowed[(j * 5 + i * 3 + k * 7) % allowed.length]);
        let key = [...plan.keys()].find(x => { const [t, s] = x.split('|'); return plan.get(x).length < 2 && !solo.has(x) && can(+t) && allowed.includes(s) && free(s); });
        if (!key) for (const s of order) {
          const t = teachers.map((_, j) => (j + i) % 8).find(t => can(t) && free(s) && open[t].has(s) && !plan.has(`${t}|${s}`));
          if (t !== undefined) { key = `${t}|${s}`; plan.set(key, []); if (plan.size % 7 === 4) solo.add(key); break; }
        }
        days.add(key.split('|')[1].slice(0, 2)); plan.get(key).push([i, sub]);
      }
    });
    let c = 0;
    for (const [key, who] of plan) {
      const [t, s] = key.split('|'), code = codeAt(s.slice(3)), offset = (DAYS.indexOf(s.slice(0, 2)) + 6) % 7; c++;
      for (let w = 0; w < 8; w++) for (const [i, sub] of who) {
        const date = addDays(first, 7 * w + offset), id = placeStudent(db, { teacher_id: +t + 1, date, code, room: 'ABCDEFGH'[t] + '區' }, ids[i], sub);
        if (date < today) roll(db, id, ids[i], i === 17 && date > addDays(today, -11) || i === 1 && date > addDays(today, -15) || i === 26 && date > addDays(today, -8) ? '缺席' : { 0: '缺席', 5: '遲到', 9: '請假' }[(c * 7 + w * w * 5 + i * 3) % 17] || '出席');
      }
    }
    // 續報與未繳帳單：[學生, 堂數, 幾天前, 已收比例, 選項]
    for (const [i, n, ago, ratio, o] of [[1, 10, 20, 0], [9, 10, 17, 0], [5, 20, 3, 0], [21, 10, 1, 0], [13, 10, 12, 1], [25, 20, 9, 1, { kind: '早鳥折讓', discount: 500 }], [29, 10, 15, 1], [33, 20, 25, .5, { parts: 2 }], [37, 40, 22, .34, { parts: 3, kind: '團報折讓', discount: 1000 }], [0, 20, 6, 1], [7, 20, 11, .5, { parts: 2 }], [17, 10, 18, 0]]) {
      const b = buy(db, ids[i], n, price[n], addDays(today, -ago), o), due = one(db, 'SELECT due FROM bills WHERE id=?', [b]).due;
      if (ratio) addEntry(db, b, { kind: '收款', amount: ratio === 1 ? due : Math.ceil(due * ratio), date: addDays(today, -ago + 1), note: '現金' });
    }
    // 轉班差額與退費
    addEntry(db, one(db, 'SELECT id FROM purchases WHERE student_id=?', [ids[13]]).id, { kind: '轉班差額', amount: 1200, date: addDays(today, -5), note: '換成加強班' });
    addEntry(db, one(db, 'SELECT id FROM purchases WHERE student_id=?', [ids[PAUSED]]).id, { kind: '退費', amount: 8500, lessons: -10, date: addDays(today, -7), note: '休學，退 10 堂' });
    // 缺課的後續：三分之一已補課、三分之一已排補課、其餘待補
    all(db, "SELECT * FROM makeup_list WHERE status='待補課' ORDER BY date, id").forEach((m, k) => {
      if (k % 3 === 2 || [ids[1], ids[17], ids[26]].includes(m.student_id)) return;
      const seat = makeupSeats(db, m.student_id, m.subject_id, k % 3 ? today : m.date, 13).find(x => k % 3 || x.date < today);
      if (!seat || one(db, 'SELECT available a FROM balances WHERE student_id=?', [m.student_id]).a < 1) return;
      addChange(db, { makeup_id: m.id, teacher_id: seat.teacher_id, date: seat.date, code: codeAt(seat.start_time), room: seat.room, reason: `${m.reason}補課` }, addDays(m.date, 1), true);
      if (seat.date < today) roll(db, one(db, 'SELECT lesson_id i FROM lesson_students WHERE makeup_id=?', [m.id]).i, m.student_id, '出席');
    });
    // 代課：一張已核准、一張待核准
    let left = 2;
    for (const l of all(db, 'SELECT * FROM lessons WHERE date>? ORDER BY date, start_time', [today])) {
      const t = left && substitutes(db, l)[0]; if (!t) continue;
      addChange(db, { lesson_id: l.id, teacher_id: t.id, date: l.date, code: codeAt(l.start_time), room: l.room, reason: left === 2 ? '老師請病假' : '老師研習' }, today, left === 2); left--;
    }
    for (const [ago, d] of [[12, '京默成老師 B 時段 已經有課'], [6, 'C區 A 時段 已經額滿'], [2, '王品睿 A 時段 已經有課']]) db.run('INSERT INTO clashes (date,detail) VALUES (?,?)', [addDays(today, -ago), d]);
    for (const [i, ago, way, content, st] of [[17, 3, '電話', '媽媽說最近社團比較忙，約好下週恢復上課', '跟進中'], [1, 6, 'LINE', '詢問缺課原因，尚未回覆', '跟進中'], [9, 10, '電話', '提醒繳費，家長說月底匯款', '跟進中'], [4, 20, '面談', '說明期中考進步情形，家長滿意', '已結案']])
      db.run('INSERT INTO contacts (student_id,date,way,content,status) VALUES (?,?,?,?,?)', [ids[i], addDays(today, -ago), way, content, st]);
    for (const [i, subject, n, slots, note] of [[4, 2, 4, '週六 13:00、週日 13:00', '想加強閱讀測驗'], [12, 3, 4, '週二 18:15、週四 18:15', ''], [20, 6, 6, '週三 20:00、週五 20:00', '準備段考'], [28, 1, 2, '週六 10:30、週日 14:45', '']])
      request(db, ids[i], subject, n, slots, note, addDays(today, -2));
    db.run("UPDATE students SET status='休學' WHERE id=?", [ids[PAUSED]]);
    demoRates(db);
    // 過去的打卡：大多準時，少數遲到、早退、忘記打卡
    const hm = m => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
    for (const d of all(db, `SELECT teacher_id t, date, MIN(start_time) a, MAX(start_time) b FROM (SELECT teacher_id,date,start_time FROM lessons UNION SELECT teacher_id,date,start_time FROM duties) WHERE date<? GROUP BY 1,2 ORDER BY 2,1`, [today])) {
      const k = (d.t * 5 + weekday(d.date) * 7 + +d.date.slice(8) * 3) % 23; if (k === 4) continue;
      const end = mins(PERIODS[codeAt(d.b)][1]);
      db.run('INSERT INTO punches (teacher_id,date,clock_in,clock_out) VALUES (?,?,?,?)', [d.t, d.date, hm(mins(d.a) + (k === 9 ? 8 : -3 - k % 11)), k === 13 ? null : hm(end + (k === 17 ? -12 : 2 + k % 9))]);
    }
  });
}

if (typeof module !== 'undefined') module.exports = { SCHEMA, COLUMNS, SLOTS, PERIODS, GRADES, all, one, tx, addStudent, buy, request, placeStudent, checkLesson, setShifts, saveDuty, parseDuty, dayPunch, payroll, addRates, addAdmin, checkAdmin, hashPassword, openSeats, addEntry, voidEntry, splitDue, billList, roll, makeupSeats, substitutes, addChange, approveChange, risks, kpis, RULES, KPIS, upgrade, arrange, unseat, convert, parseDate, parseCSV, checkImport, formRow, textRow, seed, addDays, weekday };
