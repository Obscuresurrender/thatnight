const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const today = () => ymd(new Date());
const money = n => Number(n || 0).toLocaleString('zh-TW') + ' 元';
let SQL, db, old, pending = [];
const q = (sql, p) => all(db, sql, p);

// ---- 儲存：整個 SQLite 檔放進 IndexedDB ----
const idb = (mode, fn) => new Promise((ok, no) => {
  const open = indexedDB.open('cram-school', 1);
  open.onupgradeneeded = () => open.result.createObjectStore('file');
  open.onerror = () => no(open.error);
  open.onsuccess = () => {
    const t = open.result.transaction('file', mode), r = fn(t.objectStore('file'));
    t.oncomplete = () => { open.result.close(); ok(r.result); };
    t.onerror = t.onabort = () => no(t.error);
  };
});
const tabs = new BroadcastChannel('cram-school');
tabs.onmessage = async () => { openDb(await idb('readonly', s => s.get('db'))); $('#dlg').close(); render(); toast('另一個分頁更新了資料，已重新載入'); };
function openDb(bytes) {
  let next = new SQL.Database(bytes);
  if (!bytes) { next.run(SCHEMA); seed(next); }
  else {
    const v = one(next, 'PRAGMA user_version').user_version;
    if (v < 2 || v > 9) { next.close(); throw new Error('不是本系統的資料庫檔'); }
    if (v === 8) tx(next, () => addRates(next));
    if (v < 8) { // 舊版：沒改過的範例直接換成新範例（保留管理帳號），改過的就搬資料
      const prev = next, is = (...n) => ['students', 'teachers', 'lesson_students', 'requests', 'purchases'].every((t, i) => one(prev, `SELECT COUNT(*) n FROM ${t}`).n === n[i]);
      next = new SQL.Database(); next.run(SCHEMA);
      if (v < 5 ? is(24, 5, 208, 4, 28) : is(40, 8, 544, 4, 44)) { seed(next); if (v === 7) for (const a of all(prev, 'SELECT * FROM admins')) next.run('INSERT INTO admins VALUES (?,?,?)', [a.username, a.salt, a.hash]); }
      else tx(next, () => v < 5 ? convert(prev, next) : upgrade(prev, next));
      prev.close();
    }
  }
  addAdmin(next);
  one(next, 'SELECT * FROM balances, lessons, requests, teacher_subjects, plans, shifts, duties, punches, admins, bills, makeup_list, changes, contacts, rates LIMIT 1');
  next.run('PRAGMA foreign_keys=ON');
  db?.close(); db = next;
}
function save() {
  const bytes = db.export();
  db.run('PRAGMA foreign_keys=ON'); // export() 會重開連線，設定要重下
  return idb('readwrite', s => s.put(bytes, 'db')).then(() => tabs.postMessage(1), () => toast('無法存進瀏覽器，請先下載資料庫檔備份'));
}
function commit(msg, fn) { // 一次變更：交易、儲存、重畫
  try { tx(db, fn); } catch (e) { if (e.clash) { db.run('INSERT INTO clashes (date,detail) VALUES (?,?)', [today(), e.message]); save(); } toast(/UNIQUE/.test(e.message) ? '名稱重複，請換一個' : '沒有儲存：' + e.message); return false; }
  save(); render(); if (msg) toast(msg); return true;
}
let timer;
function toast(t) { // popover 才會顯示在對話框上面
  const el = $('#toast'); el.textContent = t; if (el.matches(':popover-open')) el.hidePopover(); el.showPopover();
  clearTimeout(timer); timer = setTimeout(() => el.hidePopover(), 5000);
}

// ---- 畫面 ----
// heads: 標題陣列；rows: 已跳脫的儲存格 HTML
const table = (heads, rows, empty) => rows.length
  ? `<div class="scroll"><table class="stack"><thead><tr>${heads.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map(r =>
      `<tr>${r.map((c, i) => `<td data-l="${heads[i]}"><span>${c}</span></td>`).join('')}</tr>`).join('')}</tbody></table></div>`
  : `<p class="mute">${empty}</p>`;
const options = (list, sel) => list.map(([v, t]) => `<option value="${esc(v)}"${String(v) === String(sel) ? ' selected' : ''}>${esc(t)}</option>`).join('');
const same = list => list.map(v => [v, v]);
const subjectOptions = sel => options(q('SELECT id,name FROM subjects ORDER BY id').map(s => [s.id, s.name]), sel);
const ui = { search: '', status: '在學', date: null, week: 0, pay: 'open', sid: null, tid: null, admin: null, day: null, salary: null, pid: null, from: null, to: null, sql: "SELECT s.id AS 學號, s.name AS 姓名, b.bought AS 購買, b.used AS 已上, b.booked AS 已排, b.available AS 可再排\nFROM balances b JOIN students s ON s.id = b.student_id\nORDER BY b.available;" };
try { ui.sid = sessionStorage.getItem('sid'); ui.tid = +sessionStorage.getItem('tid') || null; ui.admin = sessionStorage.getItem('admin'); ui.pid = sessionStorage.getItem('pid'); } catch {}
const now = () => { const d = new Date(); return { date: ymd(d), time: `${pad(d.getHours())}:${pad(d.getMinutes())}` }; };
const hours = m => `${Math.floor(m / 60)} 小時 ${m % 60} 分`;
const monday = () => addDays(today(), 7 * ui.week - (weekday(today()) + 6) % 7);
const LESSONS = `SELECT l.*, t.name teacher, t.short FROM lessons l JOIN teachers t ON t.id=l.teacher_id`;
const SEATS = `SELECT x.*, s.name, s.grade, sb.name subject, sb.short sub FROM lesson_students x JOIN students s ON s.id=x.student_id JOIN subjects sb ON sb.id=x.subject_id`;
const gradeNo = g => GRADES.indexOf(g) + 1 || '';
const nice = d => `${+d.slice(5, 7)}月${+d.slice(8)}日`;

// 每週班表：上方是老師可排時段，下方依時段列出 老師、學生、年級科目
const weekStep = () => `<span class="step"><button data-act="week" data-id="-1">上一週</button><button data-act="week" data-id="0"${ui.week ? '' : ' disabled'}>本週</button><button data-act="week" data-id="1">下一週</button></span>`;
function roster() {
  const from = monday(), to = addDays(from, 6), t = today(), days = [0, 1, 2, 3, 4, 5, 6].map(i => addDays(from, i));
  const ls = q(`${LESSONS} WHERE l.date BETWEEN ? AND ? ORDER BY t.id`, [from, to]);
  const seat = q(`${SEATS} JOIN lessons l ON l.id=x.lesson_id WHERE l.date BETWEEN ? AND ? ORDER BY x.rowid`, [from, to]);
  const sh = q("SELECT h.*, t.short, t.name FROM shifts h JOIN teachers t ON t.id=h.teacher_id WHERE t.status='在職' AND h.date BETWEEN ? AND ? ORDER BY t.id, h.start_time", [from, to]);
  const du = q('SELECT d.*, t.short, t.name FROM duties d JOIN teachers t ON t.id=d.teacher_id WHERE d.date BETWEEN ? AND ? ORDER BY t.id', [from, to]);
  const kid = s => s ? `<span${s.status === '請假' ? ' class="off" title="請假"' : ''}>${esc(s.name)}</span><i>${gradeNo(s.grade)}${esc(s.sub)}</i>` : '<span class="free">空位</span><i></i>';
  const cell = (d, code) => {
    const start = PERIODS[code][0], at = x => x.date === d && x.start_time === start, busy = new Set([...ls, ...du].filter(at).map(x => x.teacher_id));
    const idle = sh.filter(x => at(x) && !busy.has(x.teacher_id));
    return `<div class="cell${d === t ? ' now' : ''}">${du.filter(at).map(x => `<button class="line duty" data-act="edit-duty" data-id="${x.teacher_id}|${d}|${start}"><b>${esc(x.short)}</b><span>${esc(x.title)}</span></button>`).join('')}${ls.filter(at).map(l => { const s = seat.filter(x => x.lesson_id === l.id);
      return `<button class="line${s.length < 2 ? ' half' : ''}" data-act="edit-lesson" data-id="${l.id}" title="${esc(l.teacher)}老師 ${esc(l.room)}"><b>${esc(l.short)}</b>${kid(s[0])}${kid(s[1])}</button>`; }).join('')}${idle.length ? `<p class="idle">有空：${idle.map(x => esc(x.short)).join('、')}</p>` : ''}</div>`;
  };
  const time = code => `<div class="time"><b>${code}</b>${PERIODS[code].join('<br>')}</div>`;
  const head = d => `<div class="head${d === t ? ' now' : ''}">${nice(d)} 星期${DAYS[weekday(d)][1]}</div>`;
  const avail = d => { const m = new Map(); for (const x of sh.filter(x => x.date === d)) m.set(x.short, (m.get(x.short) || '') + codeAt(x.start_time)); return `<div class="avail">${[...m].map(([n, c]) => `<span><b>${esc(n)}</b> <i>${c}</i></span>`).join('') || '<span class="mute">沒有老師開放</span>'}</div>`; };
  const row = (a, f, b) => a + days.slice(0, 5).map(f).join('') + b + days.slice(5).map(f).join('');
  return `<div class="bar"><h2>${nice(from)}到${nice(to)}班表</h2>${weekStep()}<button data-act="add-duty">排行政班</button><button class="dl" data-act="print">列印班表</button></div>
    <div class="sheet" tabindex="0" role="region" aria-label="每週班表"><div class="roster">${row('<div class="head"></div>', head, '<div class="head"></div>')}${row('<div class="time">可排<br>時段</div>', avail, '<div class="time">可排<br>時段</div>')}${DAY_CODES.weekday.map((c, i) => { const w = DAY_CODES.weekend[i]; return time(c) + days.slice(0, 5).map(d => cell(d, c)).join('') + time(w) + days.slice(5).map(d => cell(d, w)).join(''); }).join('')}</div></div>
    <p class="mute key"><span class="k"></span>兩位學生　<span class="k half"></span>還可以再排 1 人　<span class="k duty"></span>行政班　數字是年級，例如「8數」是國二數學。點任一列可以修改。</p>`;
}
const periodOptions = Object.entries(PERIODS).map(([c, p]) => [c, `${c} ${p.join('–')}${DAY_CODES.weekday.includes(c) ? DAY_CODES.weekend.includes(c) ? '' : '（平日）' : '（假日）'}`]);
const seats = b => `${b.available} 堂${b.booked ? ` <span class="mute">（另排 ${b.booked}）</span>` : ''}`;
const REQUESTS = `SELECT r.*, s.name, s.grade, sb.name subject, b.available, (SELECT COUNT(*) FROM lesson_students WHERE request_id=r.id) done
  FROM requests r JOIN students s ON s.id=r.student_id JOIN subjects sb ON sb.id=r.subject_id JOIN balances b ON b.student_id=s.id`;
const want = r => r.lessons ? `${r.lessons} 堂${r.done ? `（已排 ${r.done}）` : ''}` : '堂數未定';

const views = {
  login: () => `<form id="alogin" class="login"><h2>管理端登入</h2><label>帳號<input name="user" id="a-user" required autocomplete="username" autocapitalize="off" spellcheck="false"></label><label>密碼<input name="pass" id="a-pass" type="password" required autocomplete="current-password"></label><button class="main">登入</button>
    <p class="mute">學員和講師請從右上角進入。</p></form>`,
  home() {
    const n = one(db, `SELECT (SELECT COUNT(*) FROM students WHERE status='在學') s, (SELECT COUNT(*) FROM requests r JOIN students s ON s.id=r.student_id WHERE r.status='待安排' AND s.status='在學') r, (SELECT COUNT(*) FROM changes WHERE status='待核准') c`), a = alerts();
    const low = q(`SELECT s.id,s.name,s.guardian_phone,b.remaining,b.available FROM balances b JOIN students s ON s.id=b.student_id WHERE s.status='在學' AND b.available<=2 ORDER BY b.available, b.remaining, s.name LIMIT 10`);
    return `<p class="sum">在學 <b>${n.s}</b> 人<a href="#schedule">待排選科 <b>${n.r}</b> 筆</a><a href="#changes">待核准異動 <b>${n.c}</b> 筆</a><a href="#alerts">待補課 <b>${a.back.length}</b> 筆</a><a href="#alerts">連續缺課 <b>${a.streak.length}</b> 人</a><a href="#alerts">逾期欠費 <b>${a.late.length}</b> 筆</a></p>` + roster() + `
      <h3>堂數快用完，可以提醒續報</h3>${table(['姓名', '還沒上', '可再排', '家長電話'], low.map(b => [person(b), `${b.remaining} 堂`, `${b.available} 堂`, esc(b.guardian_phone)]), '沒有堂數快用完的學生。')}`;
  },
  // ---- 每天要處理的例外 ----
  alerts() {
    const a = alerts(), t = today(), last = new Map(q('SELECT student_id, MAX(date) d FROM contacts GROUP BY 1').map(x => [x.student_id, x.d])), call = id => `<button class="link" data-act="contact" data-id="${esc(id)}">記錄聯繫</button>`, seen = id => last.get(id) || '尚未聯繫';
    const cases = q("SELECT c.*, s.name FROM contacts c JOIN students s ON s.id=c.student_id WHERE c.status='跟進中' ORDER BY c.date");
    return `<h2>今天要處理的事</h2><p class="sum"><a href="#alerts" data-jump="a1">待補課 <b>${a.back.length}</b> 筆</a><a href="#alerts" data-jump="a2">連續缺課 <b>${a.streak.length}</b> 人</a><a href="#alerts" data-jump="a3">逾期應收 <b>${money(a.late.reduce((n, b) => n + b.overdue, 0))}</b></a><a href="#alerts" data-jump="a4">近 30 天攔截衝堂 <b>${a.clash.length}</b> 次</a></p>
      <h3 id="a1">待補課（缺課超過 ${RULES.makeupDays} 天還沒排，標成紅色）</h3>${table(['學生', '缺課', '科目', '原因', '已過', '操作'], a.back.map(m => { const d = daysUTC(t) - daysUTC(m.date); return [person({ id: m.student_id, name: m.name }), `${dayName(m.date, m.start_time)}`, esc(m.subject), m.reason, `<span class="${d > RULES.makeupDays ? 'red' : ''}">${d} 天</span>`,
        `${m.wait ? '<a href="#changes">異動單待核准</a> ' : `<button class="main" data-act="makeup" data-id="${m.id}">排補課</button> `}<button class="link" data-act="waive" data-id="${m.id}">不補課</button>`]; }), '沒有待補課。')}
      <h3 id="a2">連續缺課 ${RULES.streak} 次以上</h3>${table(['學生', '連續缺課', '近四週出席率', '家長電話', '最近聯繫', '操作'], a.streak.map(s => [person(s), `<span class="red">${s.streak} 次</span>`, `${s.rate ?? '—'}%`, `${esc(s.guardian)} ${esc(s.guardian_phone)}`, seen(s.id), call(s.id)]), '沒有連續缺課的學生。')}
      <h3 id="a3">逾期應收帳款</h3>${table(['學生', '應收淨額', '已收', '逾期金額', '家長電話', '最近聯繫', '操作'], a.late.map(b => [person({ id: b.student_id, name: b.name }), money(b.net), money(b.received), `<span class="red">${money(b.overdue)}</span>`, `${esc(b.guardian)} ${esc(b.guardian_phone)}`, seen(b.student_id), `<button class="main" data-act="receive" data-id="${b.id}">收款</button> ${call(b.student_id)}`]), '沒有逾期帳款。')}
      <h3>跟進中的個案</h3>${table(['學生', '日期', '方式', '內容', '操作'], cases.map(c => [person({ id: c.student_id, name: c.name }), c.date, esc(c.way), esc(c.content), `<button class="link" data-act="close-case" data-id="${c.id}">結案</button>`]), '沒有跟進中的個案。')}
      <h3 id="a4">近 30 天攔截的衝堂</h3>${table(['日期', '攔截原因'], a.clash.map(c => [c.date, esc(c.detail)]), '沒有攔截紀錄。')}`;
  },
  // ---- 代課、調課、補課異動單 ----
  changes() {
    const cs = q("SELECT * FROM changes ORDER BY status<>'待核准', id DESC LIMIT 100");
    return `<h2>異動單</h2><p class="mute">代課和調課：在班表點那堂課登記。補課：在「警示」的待補課登記。登記時會檢查老師、教室、學生三項衝堂，核准後班表、點名和鐘點一起更新。</p>` +
      table(['單號', '類型', '學生', '原本', '改成', '原因', '登記日', '狀態', '操作'], cs.map(c => [c.id, `<b>${c.kind}</b>`, esc(c.who), esc(c.before), esc(c.after), esc(c.reason), c.created, c.status === '待核准' ? '<span class="red">待核准</span>' : c.status,
        c.status === '待核准' ? `<button class="main" data-act="approve" data-id="${c.id}">核准</button> <button class="link" data-act="reject" data-id="${c.id}">退回</button>` : '']), '還沒有異動單。');
  },
  // ---- 學生 360° 檔案 ----
  profile() {
    const s = one(db, 'SELECT s.*, b.* FROM students s JOIN balances b ON b.student_id=s.id WHERE s.id=?', [ui.pid]);
    if (!s) return '<h2>學生檔案</h2><p>請到「學生」點選一位學生。</p>';
    const t = today(), r = risks(db, t).get(s.id), from = addDays(t, -7 * RULES.weeks);
    const ls = q(`SELECT l.date,l.start_time,t.name teacher,sb.name subject,x.status,x.makeup_id FROM lesson_students x JOIN lessons l ON l.id=x.lesson_id JOIN teachers t ON t.id=l.teacher_id JOIN subjects sb ON sb.id=x.subject_id WHERE x.student_id=? ORDER BY l.date DESC, l.start_time DESC`, [s.id]);
    const recent = ls.filter(l => l.status !== '已排' && l.date >= from && l.date <= t), n = k => recent.filter(l => l.status === k).length, bs = billList(db, t, s.id);
    const sub = q(`SELECT sb.name, COUNT(*) n, SUM(x.status<>'已排') done FROM lesson_students x JOIN subjects sb ON sb.id=x.subject_id WHERE x.student_id=? GROUP BY sb.id`, [s.id]);
    return `<div class="bar"><h2>${esc(s.name)}</h2><span class="mute">${esc(s.id)}，${esc(s.school)} ${esc(s.grade)}，${s.status}</span><button data-act="edit-student" data-id="${esc(s.id)}">編輯資料</button><button data-act="contact" data-id="${esc(s.id)}">記錄聯繫</button><a href="#students">回學生名單</a></div>
      ${r ? `<p class="risk ${level(r.level)}"><b>${r.level}</b>${r.flags.length ? esc(r.flags.join('；')) : '出席、補課和繳費都正常'}</p>` : ''}
      <p>${esc(s.guardian)}（${esc(s.relation || '家長')}）${esc(s.guardian_phone)}</p>
      <div class="two"><section><h3>修課紀錄</h3>${table(['科目', '已上', '還沒上'], sub.map(x => [esc(x.name), `${x.done} 堂`, `${x.n - x.done} 堂`]), '還沒有排課。')}<p>可再排 ${s.available} 堂</p></section>
      <section><h3>近四週出缺勤</h3>${table(['出席', '遲到', '請假', '缺席', '出席率'], [[n('出席'), n('遲到'), n('請假'), n('缺席'), r?.rate == null ? '—' : r.rate + '%']])}</section></div>
      <h3>缺課與補課</h3>${makeupTable(s.id, true)}
      <h3>帳務</h3>${billTable(bs)}
      <h3>親師聯繫</h3>${table(['日期', '方式', '內容', '狀態'], q('SELECT * FROM contacts WHERE student_id=? ORDER BY date DESC, id DESC', [s.id]).map(c => [c.date, esc(c.way), esc(c.content), c.status === '跟進中' ? `跟進中 <button class="link" data-act="close-case" data-id="${c.id}">結案</button>` : c.status]), '還沒有聯繫紀錄。')}
      <h3>上課紀錄</h3>${table(['日期', '時段', '老師', '科目', '狀態'], ls.slice(0, 40).map(l => [`${l.date} ${DAYS[weekday(l.date)]}`, `${codeAt(l.start_time)} ${l.start_time}`, esc(l.teacher), esc(l.subject), l.status + (l.makeup_id ? '（補課）' : '')]), '還沒有上課紀錄。')}`;
  },
  // ---- 主管決策 ----
  kpi() {
    const t = today(); ui.from ||= addDays(t, -30); ui.to ||= t;
    const v = kpis(db, ui.from, ui.to, t), rs = [...risks(db, t).values()], count = k => rs.filter(r => r.level === k).length, bs = billList(db, t), sum = k => bs.reduce((n, b) => n + b[k], 0);
    const weeks = Array.from({ length: 6 }, (_, i) => addDays(addDays(t, -((weekday(t) + 6) % 7)), -7 * (5 - i))).map(d => { const k = kpis(db, d, addDays(d, 6), t)[3]; return [`${nice(d)}起`, k[1] ? 100 * k[0] / k[1] : 0, k[1] ? `${pct(k)}（${k[0]}/${k[1]}）` : '沒有課']; });
    const cash = q("SELECT SUBSTR(e.date,1,7) m, SUM(CASE WHEN kind='收款' THEN amount WHEN kind='退費' THEN -amount ELSE 0 END) n FROM entries e WHERE voided IS NULL GROUP BY 1 ORDER BY 1 DESC LIMIT 6").reverse(), top = Math.max(1, ...cash.map(c => c.n));
    const dup = one(db, 'SELECT COUNT(*) n FROM (SELECT 1 FROM students GROUP BY name, birthday HAVING COUNT(*)>1)').n, gap = sum('net') - sum('received') - sum('open');
    return `<div class="bar"><h2>經營指標</h2><span class="step"><input id="k-from" type="date" aria-label="本期開始" value="${ui.from}"><input id="k-to" type="date" aria-label="本期結束" value="${ui.to}"></span><button data-act="range" data-id="30">近 30 天</button><button data-act="range" data-id="90">近 90 天</button><button data-act="range" data-id="m">本月</button></div>
      <dl class="kpi">${KPIS.map(([name], i) => `<div><dt>${name}</dt><dd>${pct(v[i])}</dd><dd class="mute">${v[i].map(x => x.toLocaleString()).join(' ÷ ')}</dd></div>`).join('')}</dl>
      <div class="two"><section><h3>每週出席與補課完成率</h3>${bars(weeks)}</section>
      <section><h3>流失風險分布</h3>${bars(['正常', '觀察', '高風險'].map(k => [k, 100 * count(k) / (rs.length || 1), `${count(k)} 人`]))}<h3>每月實收（扣除退費）</h3>${bars(cash.map(c => [c.m, 100 * Math.max(0, c.n) / top, money(c.n)]))}</section></div>
      <h3>高風險和觀察名單</h3>${table(['學生', '等級', '原因', '家長電話', '操作'], rs.filter(r => r.level !== '正常').sort((a, b) => (b.level === '高風險') - (a.level === '高風險') || b.flags.length - a.flags.length).map(r => [person(r), riskTag(r.level), esc(r.flags.join('；')), esc(r.guardian_phone), `<button class="link" data-act="contact" data-id="${esc(r.id)}">記錄聯繫</button>`]), '目前沒有風險學生。')}
      <h3>指標定義</h3>${table(['指標', '算法', '說明'], [...KPIS, ['連續缺課', '最近連續請假或缺席的次數', `達 ${RULES.streak} 次列入警示`], ['觀察／高風險', '看四項：連續缺課、出席率、待補課、逾期欠費', `連續缺課 ${RULES.streak} 次、近四週出席率低於 ${RULES.rate}%、待補課 ${RULES.backlog} 次或超過 ${RULES.makeupDays} 天、有逾期欠費。符合一項是觀察，兩項以上或連續缺課 ${RULES.highStreak} 次是高風險`]].map(r => r.map(esc)))}
      <h3>資料檢查</h3>${table(['項目', '結果'], [['重複學號', '沒有。學號是主鍵，重複的存不進去'], ['同名同生日的學生', dup ? `<span class="red">${dup} 組，請合併</span>` : '沒有'], ['對帳平衡：應收 − 已收 − 待收', `${sum('net').toLocaleString()} − ${sum('received').toLocaleString()} − ${sum('open').toLocaleString()} ＝ ${gap ? `<span class="red">${gap}</span>` : '0，平衡'}`]])}
      <div class="dl"><h3>匯出到 Power BI 或 Excel</h3><p class="mute">星狀模型：三張事實表和四張維度表，用學號、老師編號、日期關聯。</p><div class="bar">${Object.entries(EXPORTS).map(([k, x]) => `<button data-act="export" data-id="${k}">${x[0]}</button>`).join('')}</div></div>`;
  },
  students() {
    return `<div class="bar"><h2>學生</h2><label class="file main">匯入學生資料（PDF）<input type="file" id="file" multiple></label><button data-act="edit-student">新增學生</button></div>
      <div class="bar"><input id="search" type="search" aria-label="搜尋學生" placeholder="搜尋學號、姓名、學校、電話" size="26" value="${esc(ui.search)}">
      <select id="status" aria-label="在學狀態">${options([['', '全部狀態'], ...same(['在學', '休學', '離班'])], ui.status)}</select>
      <a class="btn dl" href="templates/enrollment-form.pdf" download>下載可填寫的填寫單</a></div><div id="list">${studentList()}</div>`;
  },
  teachers() {
    const ts = q(`SELECT t.*, (SELECT GROUP_CONCAT(name,'、') FROM (SELECT s.name FROM teacher_subjects x JOIN subjects s ON s.id=x.subject_id WHERE x.teacher_id=t.id ORDER BY s.id)) can,
      (SELECT COUNT(*) FROM lessons WHERE teacher_id=t.id AND date BETWEEN ? AND ?) n FROM teachers t ORDER BY t.status DESC, t.id`, [addDays(today(), -((weekday(today()) + 6) % 7)), addDays(today(), 6 - (weekday(today()) + 6) % 7)]);
    return `<div class="bar"><h2>老師</h2><button class="main" data-act="edit-teacher">新增老師</button></div>` +
      table(['姓名', '班表簡稱', '可教科目', '電話', '本週', '狀態', '備註', '操作'], ts.map(t => [`<b>${esc(t.name)}</b>`, esc(t.short), esc(t.can || '尚未設定'), esc(t.phone), `${t.n} 堂`, t.status, esc(t.note), `<button class="link" data-act="edit-teacher" data-id="${t.id}">編輯</button>`]), '還沒有老師，請按「新增老師」。') +
      `<h3>科目</h3><div class="bar">${q('SELECT * FROM subjects ORDER BY id').map(s => `<button data-act="edit-subject" data-id="${s.id}">${esc(s.name)}</button>`).join('')}<button class="link" data-act="edit-subject">新增科目</button></div><h3>教室或座位區</h3><p class="mute">數字是同一時段可以容納幾位老師，排課時會檢查有沒有額滿。</p><div class="bar">${q('SELECT * FROM rooms ORDER BY rowid').map(r => `<button data-act="edit-room" data-id="${esc(r.name)}">${esc(r.name)}：${r.capacity}</button>`).join('')}<button class="link" data-act="edit-room">新增教室</button></div>`;
  },
  // ---- 值班表：老師每週可以值班的時段 ----
  duty() {
    const from = monday(), days = [0, 1, 2, 3, 4, 5, 6].map(i => addDays(from, i)), m = new Map();
    for (const x of q('SELECT * FROM shifts WHERE date BETWEEN ? AND ? ORDER BY start_time', [from, days[6]])) m.set(x.teacher_id + x.date, (m.get(x.teacher_id + x.date) || '') + codeAt(x.start_time));
    return `<div class="bar"><h2>${nice(from)}到${nice(days[6])}值班表</h2>${weekStep()}</div>
      <div class="bar left"><button class="dl" data-act="print-form">列印手寫值班表</button><label class="file main">讀取值班表檔案<input type="file" id="duty-file" accept="image/*,.xlsx,.csv"></label><button data-act="shifts">手動修改</button><a class="btn dl" href="templates/duty-template.xlsx" download>下載 Excel 範本</a></div>
      <p class="mute">印出這一週的表讓老師打勾，拍照或掃描成圖片後讀取。平日時段 Z 14:45、A 16:30、B 18:15、C 20:00；假日時段 X 10:30、Y 13:00、Z 14:45、A 16:30。</p>` +
      table(['老師', ...days.map(d => `${+d.slice(5, 7)}/${+d.slice(8)} ${DAYS[weekday(d)]}`)], q("SELECT id,name,short FROM teachers WHERE status='在職' ORDER BY id").map(t => [`<b>${esc(t.name)}</b>（${esc(t.short)}）`, ...days.map(d => `<b class="codes">${m.get(t.id + d) || '<span class="mute">休</span>'}</b>`)]), '還沒有老師。請先到「老師」新增。');
  },
  // ---- 管理端看打卡 ----
  clock() {
    const n = now(), day = ui.day ||= n.date, month = day.slice(0, 7), since = one(db, 'SELECT MIN(date) d FROM punches').d;
    const ts = q("SELECT id,name FROM teachers ORDER BY id"), rows = ts.map(t => ({ t, p: dayPunch(db, t.id, day, n) })).filter(x => x.p.from || x.p.list.length);
    const plan = q(`SELECT DISTINCT teacher_id t, date FROM (SELECT teacher_id,date FROM lessons UNION SELECT teacher_id,date FROM duties UNION SELECT teacher_id,date FROM punches) WHERE date LIKE ? AND date<=? AND date>=?`, [month + '%', n.date, since || '9999']);
    const total = ts.map(t => { const d = plan.filter(x => x.t === t.id).map(x => dayPunch(db, t.id, x.date, n)), c = k => d.filter(p => p.state.some(s => s.includes(k))).length;
      return { t, days: d.filter(p => p.list.length).length, min: d.reduce((a, p) => a + p.minutes, 0), late: c('遲到'), early: c('早退'), miss: c('未打卡') + c('忘記') }; }).filter(x => x.days || x.miss);
    const taught = new Map(payroll(db, month, n).map(x => [x.id, x]));
    return `<div class="bar"><h2>講師打卡</h2><span class="step"><button data-act="clock-day" data-id="-1">前一天</button><input id="c-date" type="date" aria-label="日期" value="${day}"><button data-act="clock-day" data-id="1">後一天</button></span><button data-act="edit-punch">補登打卡</button></div>` +
      table(['老師', '應到', '應離', '上班', '下班', '狀態', '備註', '操作'], rows.flatMap(({ t, p }) => (p.list.length ? p.list : [null]).map((r, i) => [`<b>${esc(t.name)}</b>`, p.from || '', p.to || '', r?.clock_in || '', r?.clock_out || '', i ? '' : `<span class="${p.bad ? 'red' : ''}">${p.state.join('、')}</span>`, esc(r?.note),
        `<button class="link" data-act="edit-punch" data-id="${r ? r.id : `new|${t.id}`}">${r ? '修改' : '補登'}</button>`])), '這天沒有老師上班。') +
      `<h3>${+month.slice(5)} 月統計</h3>` + table(['老師', '授課堂數', '其中代課', '上班天數', '總時數', '遲到', '早退', '未打卡或漏打'], total.map(x => [`<b>${esc(x.t.name)}</b>`, `${taught.get(x.t.id)?.lessons || 0} 堂`, `${taught.get(x.t.id)?.sub || 0} 堂`, `${x.days} 天`, hours(x.min), `${x.late} 次`, `${x.early} 次`, x.miss ? `<span class="red">${x.miss} 次</span>` : '0 次']), '這個月還沒有打卡紀錄。');
  },
  // ---- 薪水 ----
  salary() {
    const month = ui.salary ||= today().slice(0, 7), list = payroll(db, month, now()), sum = k => list.reduce((a, t) => a + (t[k] || 0), 0);
    return `<div class="bar"><h2>講師薪水</h2>${monthStep(month)}</div>
      <p class="sum">${month === today().slice(0, 7) ? '累計到今天' : `${+month.slice(5)} 月`}合計 <b>${money(sum('total'))}</b></p>` +
      table(['老師', '一堂課', '授課堂數', '其中代課', '授課薪水', '行政班', '行政薪水', '合計', '要確認', '操作'], list.map(t => [`<b>${esc(t.name)}</b>${t.status === '在職' ? '' : '（離職）'}`, t.rate ? money(t.rate.lesson) : '<span class="red">未設定</span>', `${t.lessons} 堂`, `${t.sub} 堂`, t.rate ? money(t.lessons * t.rate.lesson) : '', `${t.duties} 個`, t.rate ? money(t.duties * t.rate.duty) : '', t.rate ? `<b>${money(t.total)}</b>` : '', payCheck(t),
        `<button class="link" data-act="pay-detail" data-id="${t.id}">明細</button><button class="link" data-act="rate" data-id="${t.id}">設定鐘點費</button>`]), '還沒有老師。') +
      '<p class="mute">薪水 ＝ 授課堂數 × 一堂課鐘點費 ＋ 行政班個數 × 行政班鐘點費。點過名才算授課；學生全部請假的課不算，學生缺席照算。</p>';
  },
  // ---- 講師端 ----
  teacher() {
    const t = ui.tid && one(db, "SELECT * FROM teachers WHERE id=? AND status='在職'", [ui.tid]);
    if (!t) return `<form id="tlogin" class="login"><h2>講師登入</h2><label>姓名<input name="who" id="t-name" required autocomplete="off"></label><label>電話<input name="tel" id="t-tel" required autocomplete="off" inputmode="tel"></label><button class="main">登入</button>
      <label class="mute">展示用，選一位講師自動填入<select id="tdemo">${options([['', '請選擇'], ...q("SELECT id,name FROM teachers WHERE status='在職' AND phone IS NOT NULL ORDER BY id").map(x => [x.id, x.name])])}</select></label></form>`;
    const n = now(), p = dayPunch(db, t.id, n.date, n), end = addDays(n.date, 6);
    const work = q(`SELECT l.date,l.start_time,l.room,(SELECT GROUP_CONCAT(s.name || ' ' || COALESCE(s.grade,'') || sb.name,'、') FROM lesson_students x JOIN students s ON s.id=x.student_id JOIN subjects sb ON sb.id=x.subject_id WHERE x.lesson_id=l.id) what FROM lessons l WHERE l.teacher_id=?1 AND l.date BETWEEN ?2 AND ?3
      UNION ALL SELECT date,start_time,'',title FROM duties WHERE teacher_id=?1 AND date BETWEEN ?2 AND ?3 ORDER BY 1,2`, [t.id, n.date, end]);
    const rows = list => list.map(w => [`${nice(w.date)} ${DAYS[weekday(w.date)]}`, `<b>${codeAt(w.start_time)}</b> ${PERIODS[codeAt(w.start_time)].join('–')}`, esc(w.what), esc(w.room)]), heads = ['日期', '時間', '學生與科目', '座位區'];
    const mine = q('SELECT DISTINCT date FROM punches WHERE teacher_id=? AND date LIKE ? ORDER BY date DESC', [t.id, n.date.slice(0, 7) + '%']).map(x => ({ d: x.date, p: dayPunch(db, t.id, x.date, n) }));
    return `<div class="bar"><h2>${esc(t.name)}老師，你好</h2><button data-act="tlogout">登出</button></div>
      <section class="punch"><div><b id="now">${n.time}</b><span>${nice(n.date)} ${DAYS[weekday(n.date)]}</span></div>
        <button class="main" data-act="punch">${p.open ? '下班打卡' : '上班打卡'}</button>
        <p>${p.from ? `今天 ${p.from} 開始，${p.to} 結束。` : '今天沒有排課。'}${p.list.map(x => `${x.clock_in} 上班${x.clock_out ? `，${x.clock_out} 下班` : ''}`).join('；')}</p></section>
      <h3>今天的課</h3>${table(heads, rows(work.filter(w => w.date === n.date)), '今天沒有課。')}
      <h3>接下來六天</h3>${table(heads, rows(work.filter(w => w.date > n.date)), '還沒有排課。')}
      ${mySalary(t.id, n)}
      <h3>${+n.date.slice(5, 7)} 月打卡紀錄，共 ${hours(mine.reduce((a, x) => a + x.p.minutes, 0))}</h3>${table(['日期', '應到', '應離', '上下班', '狀態', '時數'], mine.map(({ d, p }) => [`${nice(d)} ${DAYS[weekday(d)]}`, p.from || '', p.to || '', p.list.map(x => `${x.clock_in}–${x.clock_out || '未打'}`).join('<br>'), `<span class="${p.bad ? 'red' : ''}">${p.state.join('、')}</span>`, hours(p.minutes)]), '這個月還沒有打卡。')}`;
  },
  schedule() {
    const rs = q(`${REQUESTS} WHERE r.status='待安排' AND s.status='在學' ORDER BY r.created, r.id`);
    return `<div class="requests"><div class="bar"><h2>待安排的選科</h2><span class="mute">營業 ${HOURS}</span><button data-act="add-request">替學生選科</button></div>` +
      table(['學生', '科目', '堂數', '可上課時段', '備註', '可用堂數', '操作'], rs.map(r => [`<b>${esc(r.name)}</b> ${esc(r.grade)}`, esc(r.subject), want(r), esc(r.slots || '未填'), esc(r.note), r.available > 0 ? `${r.available} 堂` : `<span class="red">${r.available} 堂</span>`,
        `<button class="main" data-act="arrange" data-id="${r.id}">排課</button> <button class="link" data-act="drop-request" data-id="${r.id}">取消</button>`]), '目前沒有待安排的選科。') + `</div><div class="gap"></div>${roster()}`;
  },
  attendance() {
    ui.date ||= today();
    const list = q(`SELECT l.start_time,l.end_time,l.id,t.name teacher,sb.name subject,s.id sid,s.name,s.grade,x.status,x.makeup_id,b.remaining FROM lesson_students x JOIN lessons l ON l.id=x.lesson_id JOIN teachers t ON t.id=l.teacher_id
      JOIN subjects sb ON sb.id=x.subject_id JOIN students s ON s.id=x.student_id JOIN balances b ON b.student_id=s.id WHERE l.date=? ORDER BY l.start_time,t.id,s.name`, [ui.date]);
    const last = one(db, 'SELECT MAX(date) d FROM lessons WHERE date<?', [ui.date]).d, next = one(db, 'SELECT MIN(date) d FROM lessons WHERE date>?', [ui.date]).d;
    return `<div class="bar"><h2>點名</h2>${last ? `<button data-act="go-date" data-id="${last}">前一個上課日</button>` : ''}<input id="a-date" type="date" aria-label="上課日期" value="${ui.date}">${next ? `<button data-act="go-date" data-id="${next}">後一個上課日</button>` : ''}
      <button class="main" data-act="all-present"${list.some(s => s.status === '已排') ? '' : ' disabled'}>未點的全部出席</button></div>
      <p class="mute">${DAYS[weekday(ui.date)]}，${list.length} 個座位，已點 ${list.filter(s => s.status !== '已排').length} 個。出席、遲到、缺席扣 1 堂，請假不扣。請假和缺席會自動列入待補課；補課簽到後，原本的缺課會改成「已補課」。</p>` +
      table(['時間', '老師', '科目', '學生', '還沒上', '出缺席'], list.map(s => [`<b>${codeAt(s.start_time)}</b> ${s.start_time}–${s.end_time}`, esc(s.teacher), esc(s.subject), `<b>${esc(s.name)}</b> ${esc(s.grade)}${s.makeup_id ? '（補課）' : ''}`, `${s.remaining} 堂`, `<span class="seg" role="radiogroup" aria-label="${esc(s.name)}出缺席">${['出席', '遲到', '請假', '缺席'].map(v =>
        `<label><input type="radio" name="r-${s.id}-${esc(s.sid)}" data-lesson="${s.id}" data-roll="${esc(s.sid)}" value="${v}"${v === '缺席' ? ' class="bad"' : ''}${s.status === v ? ' checked' : ''}><span>${v}</span></label>`).join('')}</span>`]), '這天沒有課。');
  },
  payments() {
    const all0 = billList(db, today()), list = ui.pay === 'open' ? all0.filter(b => b.due) : all0, sum = k => all0.reduce((n, b) => n + b[k], 0), gap = sum('net') - sum('received') - sum('open');
    return `<div class="bar"><h2>帳務</h2><select id="pay" aria-label="帳單範圍">${options([['open', '只看未結清'], ['all', '全部帳單']], ui.pay)}</select><button class="main" data-act="buy">開立帳單</button><button data-act="plans">編輯方案</button></div>
      <p>應收淨額 ＝ 原定學費 − 折讓 ± 轉班差額 − 退費。全部帳單對帳：應收 ${money(sum('net'))} − 已收 ${money(sum('received'))} − 待收 ${money(sum('open'))} ＝ ${gap ? `<span class="red">${money(gap)}，不平衡</span>` : '<b>0，平衡</b>'}</p>${billTable(list, true)}`;
  },
  database() {
    const counts = Object.entries({ students: '學生', teachers: '老師', purchases: '購買', requests: '選科', lessons: '課堂', lesson_students: '座位', shifts: '值班時段', punches: '打卡', makeups: '缺課', changes: '異動單', entries: '帳務異動', contacts: '親師聯繫' }).map(([t, n]) => `<li><b>${one(db, `SELECT COUNT(*) n FROM ${t}`).n}</b>${n} <span class="mute">${t}</span></li>`);
    return `<div class="bar"><h2>資料庫</h2><button class="dl" data-act="backup">下載資料庫檔</button>${old ? '<button class="dl" data-act="old">下載改版前的資料</button>' : ''}<label class="file">還原資料庫檔<input type="file" id="restore" accept=".sqlite,.db"></label><button data-act="password">修改管理密碼</button><button class="warn" data-act="reset">重設為假資料</button></div>
      <ul class="nums">${counts.join('')}</ul><h3>SQL 查詢</h3><p class="mute">只能讀取，不會改到資料。</p>
      <textarea class="sql" id="sql" aria-label="SQL 查詢" spellcheck="false">${esc(ui.sql)}</textarea><p><button class="main" data-act="sql">執行查詢</button></p><div id="result"></div>
      <h3>資料表結構</h3><pre>${esc(SCHEMA.trim())}</pre>`;
  },
  // ---- 學員端 ----
  portal() {
    const s = ui.sid && one(db, 'SELECT s.*, b.* FROM students s JOIN balances b ON b.student_id=s.id WHERE s.id=?', [ui.sid]);
    if (!s) return `<form id="login" class="login"><h2>學員登入</h2><label>學號<input name="sid" id="l-id" required autocomplete="off"></label><label>出生日期<input name="birthday" id="l-birthday" type="date" required></label><button class="main">登入</button>
      <label class="mute">展示用，選一位學員自動填入<select id="demo">${options([['', '請選擇'], ...q("SELECT id,name FROM students WHERE status='在學' ORDER BY name").map(x => [x.id, `${x.name} ${x.id}`])])}</select></label></form>`;
    const rs = q(`${REQUESTS} WHERE r.student_id=? ORDER BY r.id DESC`, [s.id]), t = today();
    const ls = q(`SELECT l.*, t.name teacher, sb.name subject, me.status FROM lesson_students me JOIN lessons l ON l.id=me.lesson_id JOIN teachers t ON t.id=l.teacher_id JOIN subjects sb ON sb.id=me.subject_id WHERE me.student_id=? ORDER BY l.date, l.start_time`, [s.id]);
    const rows = list => list.map(l => [`${l.date} ${DAYS[weekday(l.date)]}`, `${l.start_time}–${l.end_time}`, esc(l.subject), `${esc(l.teacher)}老師`, esc(l.room), l.status]);
    const heads = ['日期', '時間', '科目', '老師', '座位區', '狀態'], owe = billList(db, t, s.id).filter(b => b.due), free = canRequest(s);
    return `<div class="bar"><h2>${esc(s.name)}，你好</h2><span class="mute">${esc(s.id)}</span><button data-act="logout">登出</button></div>
      <ul class="nums"><li><b>${Math.max(0, free)}</b>堂可以選科</li><li><b>${s.booked}</b>堂已排、還沒上</li><li><b>${s.used}</b>堂已上</li></ul>
      ${owe.map(p => `<p class="red">${p.lessons} 堂的帳單還有 ${money(p.due)} 未繳，下次期限 ${p.next}。${p.overdue ? '已經逾期，請盡快繳費。' : ''}繳費後會依比例開放堂數。</p>`).join('')}
      <div class="bar left"><button class="main" data-act="pick"${free > 0 && s.status === '在學' ? '' : ' disabled'}>選擇科目</button><button data-act="buy-self"${s.status === '在學' ? '' : ' disabled'}>購買堂數</button>${free > 0 ? '' : '<span class="mute">堂數都已選完，請先購買堂數。</span>'}</div>
      <h3>我的選科</h3>${table(['科目', '堂數', '可上課時段', '狀態', '操作'], rs.map(r => [`<b>${esc(r.subject)}</b>`, want(r), esc(r.slots || '未填'), r.status, r.status === '待安排' && !r.done ? `<button class="link" data-act="drop-request" data-id="${r.id}">取消</button>` : '']), '還沒有選科。按「選擇科目」開始。')}
      <h3>接下來的課</h3>${table(heads, rows(ls.filter(l => l.date >= t)), '還沒有排課。選科後由補習班安排時間。')}
      <h3>缺課與補課</h3>${makeupTable(s.id)}
      <h3>上過的課</h3>${table(heads, rows(ls.filter(l => l.date < t).reverse()), '還沒有上課紀錄。')}`;
  }
};
// 還能選科的堂數：可用堂數扣掉已送出但還沒排的
function canRequest(s) {
  return s.available - (one(db, `SELECT SUM(MAX(0, r.lessons - (SELECT COUNT(*) FROM lesson_students WHERE request_id=r.id))) n FROM requests r WHERE r.student_id=? AND r.status='待安排'`, [s.id]).n || 0);
}
function studentList() {
  const k = `%${ui.search.trim().replace(/[\\%_]/g, '\\$&')}%`;
  const rk = risks(db, today()), list = q(`SELECT s.*, b.* FROM students s JOIN balances b ON b.student_id=s.id
    WHERE (?1='' OR status=?1) AND (id LIKE ?2 ESCAPE '\\' OR name LIKE ?2 ESCAPE '\\' OR school LIKE ?2 ESCAPE '\\' OR phone LIKE ?2 ESCAPE '\\' OR guardian_phone LIKE ?2 ESCAPE '\\')
    ORDER BY enroll_date DESC, id`, [ui.status, k]);
  return `<p class="mute">${list.length} 位學生</p>` + table(['學號', '姓名', '風險', '學校年級', '可用堂數', '家長', '入會日期', '狀態', '操作'], list.map(s => [`<b>${esc(s.id)}</b>`, person(s), rk.has(s.id) ? `<span title="${esc(rk.get(s.id).flags.join('；'))}">${riskTag(rk.get(s.id).level)}</span>` : '', `${esc(s.school)} ${esc(s.grade)}`, seats(s),
    `${esc(s.guardian)} <span class="nw">${esc(s.guardian_phone)}</span>`, esc(s.enroll_date), esc(s.status), `<button class="link" data-act="edit-student" data-id="${esc(s.id)}">編輯</button>`]), '找不到符合的學生。請換關鍵字或狀態。');
}
// ---- 共用的小元件 ----
const person = s => `<button class="link name" data-act="profile" data-id="${esc(s.id)}">${esc(s.name)}</button>`;
const level = l => ({ 正常: 'ok', 觀察: 'watch', 高風險: 'high' })[l], riskTag = l => `<span class="tag ${level(l)}">${l}</span>`;
const pct = ([a, b]) => b ? (100 * a / b).toFixed(1) + '%' : '—';
const bars = rows => `<div class="bars">${rows.map(([k, w, v]) => `<span>${esc(k)}</span><span class="track"><i style="width:${w.toFixed(1)}%"></i></span><span>${v}</span>`).join('')}</div>`;
function alerts() {
  const t = today();
  return { back: q("SELECT m.*, s.name, sb.name subject, EXISTS (SELECT 1 FROM changes c WHERE c.makeup_id=m.id AND c.status='待核准') wait FROM makeup_list m JOIN students s ON s.id=m.student_id JOIN subjects sb ON sb.id=m.subject_id WHERE m.status='待補課' AND s.status='在學' ORDER BY m.date"),
    streak: [...risks(db, t).values()].filter(r => r.streak >= RULES.streak).sort((a, b) => b.streak - a.streak), late: billList(db, t).filter(b => b.overdue).sort((a, b) => b.overdue - a.overdue),
    clash: q('SELECT * FROM clashes WHERE date>=? ORDER BY id DESC', [addDays(t, -30)]) };
}
function makeupTable(sid, admin) {
  return table(['缺課', '科目', '原因', '狀態', '補課時間', ...(admin ? ['操作'] : [])], q(`SELECT m.*, sb.name subject, (SELECT l.date || ' ' || l.start_time || ' ' || t.name || '老師' FROM lesson_students y JOIN lessons l ON l.id=y.lesson_id JOIN teachers t ON t.id=l.teacher_id WHERE y.makeup_id=m.id ORDER BY l.date DESC LIMIT 1) at
    FROM makeup_list m JOIN subjects sb ON sb.id=m.subject_id WHERE m.student_id=? ORDER BY m.date DESC`, [sid]).map(m => [`${m.date} ${codeAt(m.start_time) || ''}`, esc(m.subject), m.reason, m.status === '待補課' ? '<span class="red">待補課</span>' : m.status, esc(m.waived || m.at),
      ...(admin ? [m.status === '待補課' ? `<button class="link" data-act="makeup" data-id="${m.id}">排補課</button><button class="link" data-act="waive" data-id="${m.id}">不補課</button>` : ''] : [])]), '沒有缺課紀錄。');
}
const monthStep = m => `<span class="step"><button data-act="salary-month" data-id="-1">上個月</button><b>${m.slice(0, 4)}年${+m.slice(5)}月</b><button data-act="salary-month" data-id="1"${m >= today().slice(0, 7) ? ' disabled' : ''}>下個月</button></span>`;
const payCheck = t => [t.unmarked && `${t.unmarked} 堂還沒點名`, t.noPunch && `${t.noPunch} 天漏打卡`].filter(Boolean).map(s => `<span class="red">${s}</span>`).join('、');
function mySalary(id, n) {
  const month = ui.salary ||= n.date.slice(0, 7), t = payroll(db, month, n).find(x => x.id === id), check = payCheck(t);
  return `<div class="bar" id="my-salary"><h3>我的薪水</h3>${monthStep(month)}${t.items.length ? '<button data-act="pay-self">明細</button>' : ''}</div>` + (t.rate
    ? `<p>${month === n.date.slice(0, 7) ? '累計到今天 ' : ''}<b>${money(t.total)}</b></p><p class="mute">授課 ${t.lessons} 堂 × ${money(t.rate.lesson)}${t.duties ? `，行政班 ${t.duties} 個 × ${money(t.rate.duty)}` : ''}</p>${check ? `<p>${check}，請和補習班確認。</p>` : ''}`
    : '<p class="mute">補習班還沒有設定你的鐘點費。</p>');
}
const billTable = (list, name) => table([...(name ? ['學生'] : []), '開單日', '堂數', '原定學費', '折讓', '轉班差額', '退費', '應收淨額', '已收', '待收', '下次期限', '狀態', '操作'], list.map(b => [...(name ? [person({ id: b.student_id, name: b.name })] : []), b.created, `${b.lessons} 堂`, ...['original', 'discount', 'transfer', 'refund', 'net', 'received', 'due'].map(k => (k === 'discount' || k === 'refund' ? -b[k] || 0 : b[k]).toLocaleString()),
  b.next || '', b.state === '逾期' ? '<span class="red">逾期</span>' : b.state, `${b.due ? `<button class="link" data-act="receive" data-id="${b.id}">收款</button>` : ''}<button class="link" data-act="bill" data-id="${b.id}">明細</button>`]), '沒有未結清的帳單。');
// 匯出：[按鈕文字, 檔名, SQL]；帳務用 billList 才有逾期金額
const EXPORTS = {
  att: ['事實表：出缺勤', 'fact_attendance', () => q("SELECT x.lesson_id, x.student_id, l.teacher_id, x.subject_id, l.date, l.start_time, l.room, x.status, x.makeup_id IS NOT NULL is_makeup FROM lesson_students x JOIN lessons l ON l.id=x.lesson_id ORDER BY l.date")],
  bill: ['事實表：帳務', 'fact_billing', () => billList(db, today()).map(({ id, student_id, created, lessons, original, discount, transfer, refund, net, received, due, overdue, next, state }) => ({ bill_id: id, student_id, date: created, lessons, original, discount, transfer, refund, net, received, due, overdue, next_due: next, state }))],
  make: ['事實表：補課', 'fact_makeup', () => q('SELECT id makeup_id, lesson_id, student_id, teacher_id, subject_id, date, reason, status FROM makeup_list ORDER BY date')],
  stu: ['維度表：學生', 'dim_student', () => { const r = risks(db, today()); return q('SELECT id student_id, name, gender, school, grade, enroll_date, status FROM students').map(s => ({ ...s, risk: r.get(s.student_id)?.level || '' })); }],
  tea: ['維度表：老師', 'dim_teacher', () => q('SELECT id teacher_id, name, short, status FROM teachers')],
  sub: ['維度表：科目', 'dim_subject', () => q('SELECT id subject_id, name, short FROM subjects')],
  day: ['維度表：日期', 'dim_date', () => { const { a, b } = one(db, 'SELECT MIN(d) a, MAX(d) b FROM (SELECT date d FROM lessons UNION SELECT created FROM purchases)'), out = []; for (let d = a; d && d <= b; d = addDays(d, 1)) out.push({ date: d, year: d.slice(0, 4), month: d.slice(0, 7), weekday: DAYS[weekday(d)] }); return out; }]
};
function toCSV(rows) {
  const cell = v => { v = String(v ?? ''); if (/^[=+@]|^-(?![\d.]+$)/.test(v)) v = "'" + v; return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };
  return '\uFEFF' + [Object.keys(rows[0] || {}), ...rows.map(r => Object.values(r))].map(r => r.map(cell).join(',')).join('\r\n');
}
function render() {
  if (!db) return;
  let v = views[location.hash.slice(1)] ? location.hash.slice(1) : 'home';
  if (v === 'login') v = 'home';
  if (!ui.admin && v !== 'portal' && v !== 'teacher') v = 'login'; // 管理端頁面都要先登入
  document.body.classList.toggle('admin', !!ui.admin);
  const tab = v === 'profile' ? 'students' : v;
  for (const a of $('#nav').children) a.hash === '#' + tab ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current');
  document.body.classList.toggle('portal', v === 'portal' || v === 'teacher');
  const x = $('.sheet')?.scrollLeft; // 重畫後留在原本的捲動位置
  $('#end').textContent = v === 'portal' ? '學員端' : v === 'teacher' ? '講師端' : '';
  document.body.classList.toggle('wide', v === 'home' || v === 'schedule');
  $('#main').innerHTML = views[v]();
  if (x) $('.sheet')?.scrollTo(x, 0);
  if (window.claude || self !== top) document.querySelectorAll('.dl').forEach(e => e.remove()); // Claude 預覽頁不能下載檔案
}

// ---- 對話框 ----
function dialog(title, body, onSubmit, ok = '儲存', extra = '', wide = false) {
  const d = $('#dlg');
  d.className = wide ? 'wide' : '';
  d.innerHTML = `<form method="dialog"><h2 id="dlg-title">${title}</h2>${body}<div class="bar">${onSubmit ? `<button class="main">${ok}</button>` : ''}<button type="button" data-act="close">${onSubmit ? '取消' : '關閉'}</button>${extra}</div></form>`;
  d.firstChild.onsubmit = e => { e.preventDefault(); if (onSubmit(new FormData(e.target, e.submitter)) !== false) d.close(); };
  if (!d.open) d.showModal();
  d.scrollTop = 0; // 長明細從頭看起
}
const field = (label, name, value, attr = '', full = '') => `<label class="${full}">${label}<input name="${name}" value="${esc(value)}" ${attr}></label>`;
const select = (label, name, opts, value) => `<label>${label}<select name="${name}">${options(opts, value)}</select></label>`;
const checks = (legend, name, list, on) => `<fieldset class="full ${name}"><legend>${legend}</legend>${list.map(([v, t]) => `<label><input type="checkbox" name="${name}" value="${esc(v)}"${on.has(v) ? ' checked' : ''}>${esc(t)}</label>`).join('')}</fieldset>`;
const subjectList = () => q('SELECT id,name FROM subjects ORDER BY id').map(s => [s.id, s.name]);
const planOptions = (none, sel) => options([...(none ? [['', none]] : []), ...q('SELECT * FROM plans ORDER BY lessons').map(p => [p.lessons, `${p.lessons} 堂，${money(p.amount)}`])], sel);
const plan = n => one(db, 'SELECT * FROM plans WHERE lessons=?', [n]);
const tel = 'inputmode="tel" pattern="0[0-9]{7,9}(#[0-9]+)?" title="請填 0 開頭的電話，不加橫線"';

function editStudent(id, draft) { // draft：從 PDF 讀到、還需要人工核對的一位
  const s = id ? one(db, 'SELECT * FROM students WHERE id=?', [id]) : { status: '在學', ...draft?.data, enroll_date: draft?.data.enroll_date || today() }, x = draft?.extra;
  dialog(id ? `${esc(s.name)} ${esc(id)}` : '新增學生', `${draft ? `<p class="red">${esc(draft.errors.join('；'))}。請對照 PDF 填寫或修改。</p><div class="side"><div class="paper"><canvas aria-label="PDF 內容"></canvas></div><div>` : ''}${id ? '' : '<p>儲存後自動產生學號：入會年份加 4 碼隨機碼。</p>'}<div class="grid">
    ${field('姓名（必填）', 'name', s.name, 'required')}${select('性別', 'gender', [['', '未填'], ...same(GENDERS)], s.gender)}
    ${field('出生日期（必填）', 'birthday', s.birthday, `type="date" required max="${today()}"`)}${field('學生電話', 'phone', s.phone, tel)}
    ${field('就讀學校', 'school', s.school)}${select('年級', 'grade', [['', '未填'], ...same(GRADES)], s.grade)}
    ${field('家長姓名（必填）', 'guardian', s.guardian, 'required')}${field('與學生關係', 'relation', s.relation)}
    ${field('家長電話（必填）', 'guardian_phone', s.guardian_phone, 'required ' + tel)}${field('地址', 'address', s.address)}
    ${field(id ? '入會日期（學號已產生，不能修改）' : '入會日期（必填）', 'enroll_date', s.enroll_date, `type="date" required ${id ? 'readonly' : ''}`)}${select('狀態', 'status', same(['在學', '休學', '離班']), s.status)}
    ${id ? '' : `<label class="full">購買堂數<select name="plan">${planOptions('先不購買', x?.plan?.lessons)}</select></label>${checks('想上科目', 'subject', subjectList(), new Set(x?.subjectIds))}${checks('可上課時段', 'slot', same(SLOTS), new Set(x?.slots.split('、')))}`}
    ${field('備註', 'note', s.note, '', 'full')}</div>${draft ? '</div></div>' : ''}`, f => {
    const data = Object.fromEntries(FIELDS.map(k => [k, (f.get(k) || '').trim()]));
    if (REQUIRED.some(k => !data[k])) { toast('必填欄位不能只有空白'); return false; }
    let made = id, gone = 0;
    return commit(null, () => {
      if (id) {
        const cols = FIELDS.filter(k => k !== 'enroll_date');
        db.run(`UPDATE students SET ${cols.map(k => k + '=?')} WHERE id=?`, [...cols.map(k => data[k] || null), id]);
        if (f.get('status') !== '在學') gone = unseat(db, "student_id=? AND status='已排'", [id]);
      } else made = addStudent(db, data, { plan: plan(f.get('plan')), subjectIds: f.getAll('subject').map(Number), slots: f.getAll('slot').join('、') });
      db.run('UPDATE students SET status=? WHERE id=?', [f.get('status'), made]);
    }) && (toast(id ? gone ? `已儲存，並取消 ${gone} 堂還沒上的課` : '已儲存' : `已新增，學號是 ${made}`), !(draft && nextDraft(draft)));
  }, '儲存', id ? `<button type="button" class="warn" data-act="del-student" data-id="${esc(id)}">刪除學生</button>` : '');
}
function editTeacher(id) {
  const t = id ? one(db, 'SELECT * FROM teachers WHERE id=?', [id]) : { status: '在職' };
  const can = new Set(id ? q('SELECT subject_id s FROM teacher_subjects WHERE teacher_id=?', [id]).map(r => r.s) : []);
  dialog(id ? '編輯老師' : '新增老師', `<div class="grid">${field('姓名（必填）', 'name', t.name, 'required')}${field('班表簡稱（必填，1 到 2 個字）', 'short', t.short, 'required maxlength="2"')}${field('電話', 'phone', t.phone, tel, 'full')}${checks('可教科目（至少選一科）', 'subject', subjectList(), can)}
    ${select('狀態', 'status', same(['在職', '離職']), t.status)}${field('備註', 'note', t.note)}</div>`, f => {
    const v = [f.get('name').trim(), f.get('short').trim(), f.get('phone') || null, f.get('note').trim() || null, f.get('status')], want = f.getAll('subject').map(Number);
    if (!v[0] || !v[1] || !want.length) { toast('請填姓名和簡稱，並至少選一個科目'); return false; }
    return commit('已儲存', () => {
      if (id) {
        const lost = one(db, `SELECT s.name FROM lessons l JOIN lesson_students x ON x.lesson_id=l.id JOIN subjects s ON s.id=x.subject_id WHERE l.teacher_id=? AND l.date>=? AND (?='離職' OR x.subject_id NOT IN (${want})) LIMIT 1`, [id, today(), v[4]]);
        if (lost) throw new Error(`這位老師還有${lost.name}課沒上，請先在課表換老師或刪除`);
        db.run('UPDATE teachers SET name=?,short=?,phone=?,note=?,status=? WHERE id=?', [...v, id]); db.run('DELETE FROM teacher_subjects WHERE teacher_id=?', [id]);
      } else { db.run('INSERT INTO teachers (name,short,phone,note,status) VALUES (?,?,?,?,?)', v); id = one(db, 'SELECT last_insert_rowid() i').i; }
      for (const s of want) db.run('INSERT INTO teacher_subjects VALUES (?,?)', [id, s]);
    });
  });
}
function editSubject(id) {
  const s = id ? one(db, 'SELECT * FROM subjects WHERE id=?', [id]) : {};
  dialog(id ? '編輯科目' : '新增科目', `<div class="grid">${field('科目名稱', 'name', s.name, 'required pattern="[^、,，;；]*" title="不能包含頓號、逗號或分號"')}${field('班表簡稱（1 個字，例如 數）', 'short', s.short, 'required maxlength="2"')}</div>`, f => {
    const n = f.get('name').trim(), k = f.get('short').trim(); if (!n || !k) return false;
    return commit('已儲存', () => id ? db.run('UPDATE subjects SET name=?,short=? WHERE id=?', [n, k, id]) : db.run('INSERT INTO subjects (name,short) VALUES (?,?)', [n, k]));
  }, '儲存', id ? `<button type="button" class="warn" data-act="del-subject" data-id="${id}">刪除科目</button>` : '');
}
// 選科表單；管理端會先選學生
function requestForm(sid) {
  const s = sid && one(db, 'SELECT s.id, b.available FROM students s JOIN balances b ON b.student_id=s.id WHERE s.id=?', [sid]), max = s && canRequest(s);
  dialog(sid ? '選擇科目' : '替學生選科', `<div class="grid">${sid ? '' : `<label class="full">學生<select name="student">${options(q("SELECT s.id,s.name,b.available a FROM students s JOIN balances b ON b.student_id=s.id WHERE s.status='在學' ORDER BY s.name").map(x => [x.id, `${x.name} ${x.id}，可用 ${x.a} 堂`]))}</select></label>`}
    <label>科目<select name="subject">${subjectOptions()}</select></label>${field(sid ? `堂數（最多 ${max} 堂）` : '堂數', 'lessons', Math.min(4, max || 4), `type="number" min="1" ${sid ? `max="${max}"` : ''} required`)}
    ${checks('可上課時段（至少選一個）', 'slot', same(SLOTS), new Set())}${field('想加強的內容', 'note', '', '', 'full')}</div><p>送出後由補習班安排老師和時間，一堂課最多 2 位學生，兩位可以上不同科目。</p>`, f => {
    if (!f.getAll('slot').length) { toast('請至少選一個可上課時段'); return false; }
    return commit('已送出，等待安排', () => request(db, sid || f.get('student'), +f.get('subject'), +f.get('lessons'), f.getAll('slot').join('、'), f.get('note').trim(), today()));
  }, '送出');
}
const roomSelect = sel => select('教室', 'room', [['', '自動安排'], ...same(q('SELECT name FROM rooms ORDER BY rowid').map(r => r.name))], sel || '');
const LATER = '<button name="go" value="later">只登記，待核准</button>';
function arrangeForm(id) {
  const r = one(db, `${REQUESTS} WHERE r.id=?`, [id]), t = today();
  const info = `<p>${esc(r.name)} ${esc(r.grade)}，${want(r)}，可用 ${r.available} 堂。<br>可上課時段：<b>${esc(r.slots || '未填')}</b>${r.note ? `<br>備註：${esc(r.note)}` : ''}</p>`;
  if (r.available < 1) return dialog(`安排${esc(r.subject)}課`, info + '<p class="red">沒有可用堂數。請先到「帳務」開立帳單或收款。</p>');
  const ts = q("SELECT t.id,t.name FROM teachers t JOIN teacher_subjects x ON x.teacher_id=t.id WHERE x.subject_id=? AND t.status='在職' ORDER BY t.id", [r.subject_id]);
  if (!ts.length) return dialog(`安排${esc(r.subject)}課`, info + `<p class="red">沒有在職老師可以教${esc(r.subject)}。請先到「老師」設定可教科目。</p>`);
  const open = openSeats(db, r, t), best = open[0], slot = (r.slots || '').split('、')[0].split(' '), d = DAYS.indexOf(slot[0]);
  const date = best?.date || (d < 0 ? t : addDays(t, (d - weekday(t) + 7) % 7 || 7)), code = codeAt(best?.start_time || slot[1]) || 'A';
  dialog(`安排${esc(r.subject)}課`, info + (open.length ? `<p class="mute">符合時段的老師，點選會自動填入：</p><div class="bar left">${open.slice(0, 10).map(o => `<button type="button" data-act="fill" data-id="${esc(JSON.stringify({ teacher: o.teacher_id, date: o.date, code: codeAt(o.start_time), room: o.room || '' }))}">${DAYS[weekday(o.date)]} ${codeAt(o.start_time)} ${esc(o.teacher)}老師${o.n ? `，和${esc(o.mate)}一起` : '，整堂空著'}</button>`).join('')}</div>` : '<p class="red">學員勾選的時段沒有老師有空。可以改排其他時段，或先到「值班表」開放時段。</p>') +
    `<div class="grid">${select('老師', 'teacher', ts.map(x => [x.id, x.name]), best?.teacher_id)}${field('第一堂日期', 'date', date, 'type="date" required')}${select('上課時段', 'code', periodOptions, code)}
    ${roomSelect(best?.room)}${field('每週一堂，連續幾週', 'weeks', Math.max(1, Math.min(r.available, r.lessons ? r.lessons - r.done : 4)), `type="number" min="1" max="${r.available}" required`)}</div>`,
    f => commit('已排課', () => arrange(db, id, { teacher_id: +f.get('teacher'), date: f.get('date'), code: f.get('code'), room: f.get('room').trim() }, +f.get('weeks'))), '確認排課');
}
function editLesson(id) {
  const l = one(db, `${LESSONS} WHERE l.id=?`, [id]), who = q(`${SEATS} WHERE x.lesson_id=? ORDER BY x.rowid`, [id]), subs = substitutes(db, l);
  dialog(`${dayName(l.date, l.start_time)} ${esc(l.teacher)}老師的課`, table(['學生', '年級', '科目', '狀態', '操作'], who.map(s => [`<b>${esc(s.name)}</b>`, esc(s.grade), esc(s.subject) + (s.makeup_id ? '（補課）' : ''), s.status, `${s.status === '已排' ? `<button type="button" class="link" data-act="leave" data-id="${id}|${esc(s.student_id)}">請假</button>` : ''}<button type="button" class="link" data-act="unseat" data-id="${id}|${esc(s.student_id)}">移出這堂課</button>`])) +
    `<h3>代課或調課</h3><p class="mute">${subs.length ? '同時段可以代課的老師，點選會自動填入：' : '同時段沒有其他老師可以代課，請改時間。'}</p><div class="bar left">${subs.map(t => `<button type="button" data-act="fill" data-id="${esc(JSON.stringify({ teacher: t.id }))}">${esc(t.name)}</button>`).join('')}</div><div class="grid">
    ${select('老師', 'teacher', q("SELECT id,name FROM teachers WHERE status='在職' OR id=? ORDER BY id", [l.teacher_id]).map(x => [x.id, x.name]), l.teacher_id)}${field('日期', 'date', l.date, 'type="date" required')}
    ${select('上課時段', 'code', periodOptions, codeAt(l.start_time))}${roomSelect(l.room)}${field('原因（必填）', 'reason', '', 'required', 'full')}</div>`, f => {
    if (!f.get('reason').trim()) { toast('請填原因'); return false; }
    const now = f.get('go') !== 'later';
    return commit(now ? '已核准，班表和點名都更新了' : '已登記，等待核准', () => addChange(db, { lesson_id: l.id, teacher_id: +f.get('teacher'), date: f.get('date'), code: f.get('code'), room: f.get('room'), reason: f.get('reason').trim() }, today(), now));
  }, '核准並更新班表', `${LATER}<button type="button" class="warn" data-act="del-lesson" data-id="${id}">刪除這堂課</button>`);
}
function makeupForm(id) {
  const m = one(db, 'SELECT m.*, s.name, sb.name subject, b.available FROM makeup_list m JOIN students s ON s.id=m.student_id JOIN subjects sb ON sb.id=m.subject_id JOIN balances b ON b.student_id=m.student_id WHERE m.id=?', [id]);
  const open = makeupSeats(db, m.student_id, m.subject_id, today()), best = open[0], ts = q("SELECT t.id,t.name FROM teachers t JOIN teacher_subjects x ON x.teacher_id=t.id WHERE x.subject_id=? AND t.status='在職' ORDER BY t.id", [m.subject_id]);
  dialog(`安排${esc(m.name)}的補課`, `<p>${dayName(m.date, m.start_time)} ${esc(m.subject)}${m.reason}。${m.reason === '缺席' ? '缺席時已經扣過堂數，補課不再扣。' : `補課會扣 1 堂，目前可用 ${m.available} 堂。`}</p>
    <p class="mute">${open.length ? '三週內可以補的時間，點選會自動填入：' : '三週內沒有合適的空位，請先到「值班表」開放時段。'}</p><div class="bar left">${open.map(o => `<button type="button" data-act="fill" data-id="${esc(JSON.stringify({ teacher: o.teacher_id, date: o.date, code: codeAt(o.start_time), room: o.room || '' }))}">${nice(o.date)} ${DAYS[weekday(o.date)]} ${codeAt(o.start_time)} ${esc(o.teacher)}老師${o.n ? '（併班）' : ''}</button>`).join('')}</div>
    <div class="grid">${select('老師', 'teacher', ts.map(x => [x.id, x.name]), best?.teacher_id)}${field('日期', 'date', best?.date || today(), 'type="date" required')}${select('上課時段', 'code', periodOptions, best ? codeAt(best.start_time) : 'A')}${roomSelect(best?.room)}</div>`, f => {
    const now = f.get('go') !== 'later';
    return commit(now ? '已排補課，點名表也加上了' : '已登記，等待核准', () => addChange(db, { makeup_id: m.id, teacher_id: +f.get('teacher'), date: f.get('date'), code: f.get('code'), room: f.get('room'), reason: `${m.reason}補課` }, today(), now));
  }, '核准並排入', LATER);
}
const reasonForm = (title, text, label, fn, ok) => dialog(title, `<p>${text}</p><div class="grid">${field(label, 'why', '', 'required', 'full')}</div>`, f => { const w = f.get('why').trim(); if (!w) { toast('請填原因'); return false; } return fn(w); }, ok);
function contactForm(sid) {
  const s = one(db, 'SELECT name,guardian,guardian_phone FROM students WHERE id=?', [sid]);
  dialog(`記錄聯繫：${esc(s.name)}`, `<p>${esc(s.guardian)} ${esc(s.guardian_phone)}</p><div class="grid">${field('日期', 'date', today(), `type="date" required max="${today()}"`)}${select('方式', 'way', same(['電話', 'LINE', '面談', '其他']))}${field('內容（必填）', 'content', '', 'required', 'full')}${select('狀態', 'status', same(['跟進中', '已結案']))}</div>`, f => {
    if (!f.get('content').trim()) { toast('請填內容'); return false; }
    return commit('已記錄', () => db.run('INSERT INTO contacts (student_id,date,way,content,status) VALUES (?,?,?,?,?)', [sid, f.get('date'), f.get('way'), f.get('content').trim(), f.get('status')]));
  });
}
function roomForm(name) {
  const r = name ? one(db, 'SELECT * FROM rooms WHERE name=?', [name]) : { capacity: 1 };
  dialog(name ? '編輯教室' : '新增教室', `<div class="grid">${field('名稱', 'name', r.name, 'required')}${field('同時可容納幾位老師', 'n', r.capacity, 'type="number" min="1" required')}</div>`, f => {
    const n = f.get('name').trim(); if (!n) return false;
    return commit('已儲存', () => { if (!name) return db.run('INSERT INTO rooms VALUES (?,?)', [n, +f.get('n')]); db.run('UPDATE rooms SET name=?,capacity=? WHERE name=?', [n, +f.get('n'), name]); for (const t of ['lessons', 'changes']) db.run(`UPDATE ${t} SET room=? WHERE room=?`, [n, name]); });
  }, '儲存', name ? `<button type="button" class="warn" data-act="del-room" data-id="${esc(name)}">刪除教室</button>` : '');
}
// ---- 帳務 ----
function receiveForm(id) {
  const b = billList(db, today()).find(b => b.id === +id), next = b.parts.find(p => p.rest);
  dialog(`收款：${esc(b.name)}`, `<p>應收 ${money(b.net)}，已收 ${money(b.received)}，待收 ${money(b.due)}。</p><div class="grid">${field('收款金額（元）', 'amount', next?.rest, `type="number" min="1" max="${b.due}" required`)}${field('收款日期', 'date', today(), `type="date" required max="${today()}"`)}${field('備註（例如 現金、匯款後五碼）', 'note', '', '', 'full')}</div>${b.parts.length > 1 ? '<p class="mute">預設帶入下一期的金額，可以改成其他金額。</p>' : ''}`,
    f => commit('已收款', () => addEntry(db, +id, { kind: '收款', amount: +f.get('amount'), date: f.get('date'), note: f.get('note').trim() || null })), '確認收款');
}
function billForm(id) {
  const b = billList(db, today()).find(b => b.id === +id), es = q('SELECT * FROM entries WHERE purchase_id=? ORDER BY date, id', [id]);
  dialog(`帳單明細：${esc(b.name)} ${b.lessons} 堂`, `<p>原定學費 ${b.original.toLocaleString()} − 折讓 ${b.discount.toLocaleString()} ${b.transfer < 0 ? '−' : '＋'} 轉班差額 ${Math.abs(b.transfer).toLocaleString()} − 退費 ${b.refund.toLocaleString()} ＝ <b>應收淨額 ${money(b.net)}</b><br>已收 ${money(b.received)}，待收 ${money(b.due)}，已開放 ${b.released} 堂。</p>
    <h3>分期</h3>${table(['期限', '金額', '還要收', '狀態'], b.parts.map(p => [p.due_date, money(p.amount), money(p.rest), p.rest ? p.due_date < today() ? '<span class="red">逾期</span>' : '未到期' : '結清']), '沒有應收款項。')}
    <h3>異動紀錄</h3>${table(['日期', '項目', '金額', '堂數', '備註', '操作'], [[b.created, '原定學費', money(b.original), '', '', ''], ...es.map(e => { const x = v => e.voided ? `<s>${v}</s>` : v; return [e.date, x(e.kind), x(money(e.amount)), e.lessons ? x(e.lessons) : '', esc(e.note) + (e.voided ? ` 已作廢：${esc(e.voided)}` : ''), e.voided ? '' : `<button type="button" class="link" data-act="void" data-id="${e.id}">作廢</button>`]; })])}
    <div class="bar left">${b.due ? `<button type="button" class="main" data-act="receive" data-id="${id}">收款</button><button type="button" data-act="split" data-id="${id}">重新分期</button>` : ''}<button type="button" data-act="adjust" data-id="${id}">折讓、轉班、退費</button>${b.received || es.some(e => !e.voided) ? '' : `<button type="button" class="warn" data-act="del-purchase" data-id="${id}">刪除帳單</button>`}</div>`, null, '', '', true);
}
function payDetail(id) {
  const month = ui.salary, t = payroll(db, month, now()).find(x => x.id === +id);
  dialog(`${esc(t.name)}老師 ${+month.slice(5)} 月薪水明細`, `<p>授課 ${t.lessons} 堂，行政班 ${t.duties} 個${t.rate ? `，合計 <b>${money(t.total)}</b>` : '，還沒有設定鐘點費'}</p>` +
    table(['日期', '時段', '項目', '內容', '金額'], t.items.map(i => [`${nice(i.date)} ${DAYS[weekday(i.date)]}`, `${codeAt(i.start_time)} ${i.start_time}`, i.kind, esc(i.what), t.rate ? money(i.amount) : '']), '這個月還沒有可以計薪的課。'), null, '', '', true);
}
function rateForm(id) {
  const t = one(db, 'SELECT name FROM teachers WHERE id=?', [id]), rs = q('SELECT * FROM rates WHERE teacher_id=? ORDER BY month DESC', [id]), month = ui.salary, r = rs.find(r => r.month <= month) || {};
  dialog(`${esc(t.name)}老師的鐘點費`, `<div class="grid">${field('一堂課（元）', 'lesson', r.lesson, 'type="number" min="0" step="1" required')}${field('一個行政班（元）', 'duty', r.duty, 'type="number" min="0" step="1" required')}
    ${field('從哪個月開始', 'month', month, 'type="month" required pattern="20[0-9]{2}-(0[1-9]|1[0-2])" placeholder="2026-12"')}</div><p class="mute">之前月份的薪水不會改變。</p>
    ${rs.length ? `<h3>設定紀錄</h3>${table(['開始月份', '一堂課', '一個行政班'], rs.map(r => [r.month, money(r.lesson), money(r.duty)]))}` : ''}`, f =>
    commit('已儲存鐘點費', () => db.run('INSERT OR REPLACE INTO rates VALUES (?,?,?,?)', [id, f.get('month'), +f.get('lesson'), +f.get('duty')])));
}
function adjustForm(id) {
  dialog('折讓、轉班差額或退費', `<div class="grid">${select('項目', 'kind', same(['早鳥折讓', '團報折讓', '其他折讓', '轉班差額', '退費']))}${field('金額（元）', 'amount', '', 'type="number" required')}${field('堂數增減', 'lessons', 0, 'type="number" required')}${field('日期', 'date', today(), `type="date" required max="${today()}"`)}${field('原因（必填）', 'note', '', 'required', 'full')}</div>
    <p class="mute">轉班補差額填正數，要減收填負數。退費金額填正數；一起退掉的堂數填負數，例如退 5 堂填 -5。</p>`, f => {
    const note = f.get('note').trim(); if (!note) { toast('請填原因'); return false; }
    const lessons = +f.get('lessons'), kind = f.get('kind');
    if (lessons && kind.endsWith('折讓')) { toast('折讓不能改堂數，請用轉班差額或退費'); return false; }
    if (kind === '退費' && lessons > 0) { toast('退費的堂數要填負數或 0'); return false; }
    return commit('已登記', () => addEntry(db, +id, { kind, amount: +f.get('amount'), lessons, note, date: f.get('date') }));
  }, '登記');
}
function splitForm(id) {
  dialog('重新分期', `<div class="grid">${field('待收金額分成幾期', 'parts', 2, 'type="number" min="1" max="12" required')}${field('第一期期限', 'first', addDays(today(), 14), 'type="date" required')}</div><p class="mute">每 30 天一期。</p>`, f => commit('已重新分期', () => splitDue(db, +id, +f.get('parts'), f.get('first'))), '分期');
}
const teacherOptions = sel => options(q("SELECT id,name FROM teachers WHERE status='在職' ORDER BY id").map(t => [t.id, t.name]), sel);
function shiftForm(tid) {
  tid ||= one(db, "SELECT id FROM teachers WHERE status='在職' ORDER BY id")?.id;
  if (!tid) return toast('請先新增老師');
  const from = monday(), on = new Set(q('SELECT date,start_time FROM shifts WHERE teacher_id=? AND date BETWEEN ? AND ?', [tid, from, addDays(from, 6)]).map(s => `${DAYS[weekday(s.date)]} ${s.start_time}`));
  dialog('老師可排時段', `<div class="grid"><label>老師<select name="teacher" id="shift-teacher">${teacherOptions(tid)}</select></label>${field('從這週起套用幾週', 'weeks', 1, 'type="number" min="1" max="26" required')}
    ${checks(`${nice(from)}到${nice(addDays(from, 6))}`, 'slot', SLOTS.map(s => [s, `${s.slice(0, 2)} ${codeAt(s.slice(3))} ${s.slice(3)}`]), on)}</div><p>套用時會取代那幾週原本的設定。已經有課或行政班的時段不能取消。</p>`,
    f => commit('已儲存老師時段', () => setShifts(db, +f.get('teacher'), from, f.getAll('slot'), +f.get('weeks'))));
}
function dutyForm(key) {
  const [t, date, start] = key ? key.split('|') : [], d = key && one(db, 'SELECT * FROM duties WHERE teacher_id=? AND date=? AND start_time=?', [t, date, start]);
  dialog(key ? '編輯行政班' : '排行政班', `<div class="grid"><label>老師<select name="teacher">${teacherOptions(t)}</select></label>${field('日期', 'date', date || (ui.week ? monday() : today()), 'type="date" required')}${select('時段', 'code', periodOptions, codeAt(start) || 'A')}${field('工作內容', 'title', d?.title || '行政', 'required')}</div>`, f => {
    const v = [+f.get('teacher'), f.get('date'), PERIODS[f.get('code')][0]];
    return commit('已儲存', () => {
      if (key) db.run('DELETE FROM duties WHERE teacher_id=? AND date=? AND start_time=?', [t, date, start]);
      checkLesson(db, { teacher_id: v[0], date: v[1], start_time: v[2] }, []);
      db.run('INSERT INTO duties VALUES (?,?,?,?)', [...v, f.get('title').trim() || '行政']);
    });
  }, '儲存', key ? `<button type="button" class="warn" data-act="del-duty" data-id="${key}">刪除行政班</button>` : '');
}
function buyForm(sid) {
  dialog(sid ? '購買堂數' : '開立帳單', `<div class="grid">${sid ? '' : `<label class="full">學生<select name="student">${options(q("SELECT id,name FROM students WHERE status='在學' ORDER BY name").map(s => [s.id, `${s.name} ${s.id}`]))}</select></label>`}<label class="full">方案<select name="plan">${planOptions()}</select></label>
    ${sid ? '' : `${select('折讓', 'kind', [['', '沒有折讓'], ...same(['早鳥折讓', '團報折讓', '其他折讓'])])}${field('折讓金額（元）', 'discount', 0, 'type="number" min="0"')}${field('分幾期', 'parts', 1, 'type="number" min="1" max="12" required')}`}</div><p>第一期期限是 14 天後，之後每 30 天一期。堂數會依已繳的比例開放。</p>`,
    f => {
      const d = +f.get('discount') || 0, kind = f.get('kind') || '';
      if (!!d !== !!kind) { toast('折讓種類和金額要一起填'); return false; }
      return commit('已開立帳單', () => { const p = plan(f.get('plan')); if (!p) throw new Error('還沒有方案'); buy(db, sid || f.get('student'), p.lessons, p.amount, today(), sid ? {} : { kind, discount: d, parts: +f.get('parts') }); });
    }, sid ? '購買' : '開立');
}
function planForm() {
  const ps = q('SELECT * FROM plans ORDER BY lessons');
  dialog('編輯方案', `<p>清空堂數就會刪除那個方案。已建立的帳單不受影響。</p><div class="grid">${[...ps, {}, {}].map((p, i) => field(`方案 ${i + 1} 堂數`, 'n', p.lessons, 'type="number" min="1"') + field('金額（元）', 'amount', p.amount, 'type="number" min="0"')).join('')}</div>`, f => {
    const a = f.getAll('amount'), rows = f.getAll('n').map((n, i) => [n, a[i]]).filter(r => r[0]);
    if (!rows.length || rows.some(r => r[1] === '')) { toast('至少要有一個方案，而且都要填金額'); return false; }
    return commit('已儲存', () => { db.run('DELETE FROM plans'); for (const r of rows) db.run('INSERT INTO plans VALUES (?,?)', r); });
  });
}
function confirmDelete(title, text, fn) { dialog(title, `<p>${text}</p>`, () => commit('已刪除', fn), '刪除'); }

// ---- 管理端帳號 ----
function passwordForm() {
  dialog('修改管理密碼', `<div class="grid"><label class="full">目前的密碼<input name="old" type="password" required autocomplete="current-password"></label><label>新密碼（至少 8 個字）<input name="new" type="password" required minlength="8" autocomplete="new-password"></label><label>再輸入一次新密碼<input name="again" type="password" required autocomplete="new-password"></label></div>`, f => {
    if (f.get('new') !== f.get('again')) { toast('兩次輸入的新密碼不一樣'); return false; }
    (async () => {
      if (!await checkAdmin(db, ui.admin, f.get('old'))) return toast('目前的密碼不正確');
      const salt = hex(crypto.getRandomValues(new Uint8Array(16))), hash = await hashPassword(f.get('new'), salt);
      if (commit('已修改管理密碼', () => db.run('UPDATE admins SET salt=?,hash=? WHERE username=?', [salt, hash, ui.admin]))) $('#dlg').close();
    })().catch(e => toast('沒有儲存：' + e.message));
    return false;
  });
}

// ---- 打卡 ----
function punch() {
  const n = now(), p = dayPunch(db, ui.tid, n.date, n);
  if (!p.open) return commit(`${n.time} 上班打卡完成`, () => db.run('INSERT INTO punches (teacher_id,date,clock_in) VALUES (?,?,?)', [ui.tid, n.date, n.time]));
  const out = () => commit(`${n.time} 下班打卡完成`, () => db.run('UPDATE punches SET clock_out=? WHERE id=? AND clock_out IS NULL', [n.time, p.open.id]));
  p.to && n.time < p.to ? dialog('現在下班嗎？', `<p>今天的課到 ${p.to} 才結束，現在打卡會算早退。</p>`, out, '下班打卡') : out();
}
function punchForm(id) {
  const [kind, tid] = String(id || 'new').split('|'), p = kind === 'new' ? null : one(db, 'SELECT * FROM punches WHERE id=?', [id]);
  dialog(p ? '修改打卡' : '補登打卡', `<div class="grid"><label>老師<select name="teacher">${teacherOptions(p?.teacher_id || tid)}</select></label>${field('日期', 'date', p?.date || ui.day || today(), `type="date" required max="${today()}"`)}${field('上班時間', 'in', p?.clock_in, 'type="time" required')}${field('下班時間（還沒下班可留空）', 'out', p?.clock_out, 'type="time"')}${field('原因（必填）', 'note', p?.note, 'required', 'full')}</div>`, f => {
    const v = [+f.get('teacher'), f.get('date'), f.get('in'), f.get('out') || null, f.get('note').trim()];
    if (!v[4]) { toast('請填原因'); return false; }
    if (v[3] && v[3] <= v[2]) { toast('下班時間要晚於上班時間'); return false; }
    return commit('已儲存', () => {
      if (one(db, "SELECT 1 FROM punches WHERE teacher_id=? AND date=? AND id<>? AND clock_in<COALESCE(?,'99') AND COALESCE(clock_out,'99')>?", [v[0], v[1], p?.id || 0, v[3], v[2]])) throw new Error('和這位老師當天的另一筆打卡時間重疊');
      p ? db.run('UPDATE punches SET teacher_id=?,date=?,clock_in=?,clock_out=?,note=? WHERE id=?', [...v, p.id]) : db.run('INSERT INTO punches (teacher_id,date,clock_in,clock_out,note) VALUES (?,?,?,?,?)', v);
    });
  }, '儲存', p ? `<button type="button" class="warn" data-act="del-punch" data-id="${p.id}">刪除</button>` : '');
}
setInterval(() => { const el = $('#now'); if (el) el.textContent = new Date().toLocaleTimeString('zh-TW', { hour12: false }); }, 1000);

// ---- 值班表：列印與讀取 ----
function printForm() {
  const ts = q("SELECT id,name,short FROM teachers WHERE status='在職' ORDER BY id"), el = document.createElement('div');
  if (!ts.length) return toast('請先新增老師');
  el.id = 'print-form';
  for (let i = 0; i < ts.length; i += FORM.rows) el.innerHTML += formSVG(monday(), ts.slice(i, i + FORM.rows));
  document.body.append(el); document.body.classList.add('form');
  addEventListener('afterprint', () => { el.remove(); document.body.classList.remove('form'); }, { once: true });
  print();
}
const MARK = .035, MAYBE = .012; // 筆跡佔格子的比例：以上算有勾、介於中間請人確認
async function readDuty(file) {
  if (/\.(xlsx|csv)$/i.test(file.name)) return dutyTable(file, parseDuty(db, await readRows(file)));
  let bmp; try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { throw new Error('讀不了這個檔案。請用 JPG、PNG 圖片，或 Excel 範本。掃描成 PDF 的話，請先存成圖片。'); }
  const k = Math.min(1, 2400 / Math.max(bmp.width, bmp.height)), c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0, c.width, c.height);
  const img = g.getImageData(0, 0, c.width, c.height), sheet = readSheet(img), name = new Map(q("SELECT id,name FROM teachers WHERE status='在職'").map(t => [t.id, t.name]));
  const known = sheet.rows.filter(r => name.has(r.id)), unsure = known.reduce((n, r) => n + r.ink.filter(v => v > MAYBE && v <= MARK).length, 0), lost = sheet.rows.length - known.length;
  if (!known.length) throw new Error('表上的老師都不在名單裡。這張表可能是用另一份資料印的。');
  const pc = (v, all) => (v / all * 100).toFixed(3) + '%';
  dialog(`確認值班表：${nice(sheet.monday)}到${nice(addDays(sheet.monday, 6))}`, `<p>藍色格子是讀到的值班時段，讀錯請直接點格子修改。${unsure ? `<span class="red">有 ${unsure} 格筆跡很淡，用黃色標示，請確認。</span>` : ''}${lost ? `<span class="red">有 ${lost} 位老師已不在名單，會略過。</span>` : ''}</p>
    <div class="sheet"><div class="scan"><canvas width="1710" height="1188"></canvas>${known.map(r => r.ink.map((v, i) => `<button type="button" class="tick${v > MAYBE && v <= MARK ? ' maybe' : ''}" aria-pressed="${v > MARK}" aria-label="${esc(name.get(r.id))} ${SLOTS[i]}" data-act="tick" data-t="${r.id}" data-s="${SLOTS[i]}" style="left:${pc(FORM.x + FORM.col * i, FORM.w)};top:${pc(FORM.y + FORM.row * r.r, FORM.h)};width:${pc(FORM.col, FORM.w)};height:${pc(FORM.row, FORM.h)}"></button>`).join('')).join('')}</div></div>`, () => {
    const on = [...document.querySelectorAll('.tick[aria-pressed=true]')];
    return saveSheet(sheet.monday, known.map(r => ({ id: r.id, name: name.get(r.id), slots: on.filter(b => +b.dataset.t === r.id).map(b => b.dataset.s) })));
  }, `存入 ${known.length} 位老師的值班表`, '', true);
  // 把照片拉正，畫在格子底下方便核對
  const cv = $('.scan canvas'), o = cv.getContext('2d'), out = o.createImageData(cv.width, cv.height), z = FORM.w / cv.width;
  for (let y = 0, i = 0; y < cv.height; y++) for (let x = 0; x < cv.width; x++, i += 4) {
    const [u, v] = sheet.map((x + .5) * z, (y + .5) * z), j = (Math.round(v) * img.width + Math.round(u)) * 4, ok = u >= 0 && v >= 0 && u < img.width - 1 && v < img.height - 1;
    for (let b = 0; b < 3; b++) out.data[i + b] = ok ? img.data[j + b] : 255; out.data[i + 3] = 255;
  }
  o.putImageData(out, 0, 0);
}
function dutyTable(file, list) {
  const good = list.filter(r => !r.errors.length);
  dialog('確認值班表', `<p>${esc(file.name)}：${good.length} 位老師可以存入${list.length > good.length ? `，<span class="red">${list.length - good.length} 位有問題，不會存入</span>` : ''}。</p><div class="grid">${field('這是哪一週（選那週任何一天）', 'date', monday(), 'type="date" required')}</div>` +
    table(['老師', '值班時段', '檢查結果'], list.map(r => [`<b>${esc(r.name)}</b>`, DAYS.slice(1).concat(DAYS[0]).map(d => [d, r.slots.filter(s => s.startsWith(d)).map(s => codeAt(s.slice(3))).join('')]).filter(x => x[1]).map(x => `${x[0]} ${x[1]}`).join('、') || '整週休息', r.errors.length ? `<span class="red">${esc(r.errors.join('；'))}</span>` : '可存入']), '檔案裡沒有老師。'),
    good.length ? f => { const d = f.get('date'); return saveSheet(addDays(d, -((weekday(d) + 6) % 7)), good); } : null, `存入 ${good.length} 位老師的值班表`, '', true);
}
function saveSheet(monday0, list) {
  const kept = [];
  if (!commit(null, () => { for (const r of list) { const k = saveDuty(db, r.id, monday0, r.slots); if (k.length) kept.push(`${r.name}老師：${k.map(s => `${s.slice(0, 2)} ${codeAt(s.slice(3))}`).join('、')}`); } })) return false;
  ui.week = Math.round((daysUTC(monday0) - daysUTC(addDays(today(), -((weekday(today()) + 6) % 7)))) / 7); render();
  if (!kept.length) { toast(`已存入 ${list.length} 位老師的值班表`); return true; }
  dialog('已存入，但有時段需要處理', `<p>這些時段表上沒有勾，但是已經排了課或行政班，所以先保留。需要的話，請到班表換老師或改時間。</p><p>${kept.map(esc).join('<br>')}</p>`);
  return false;
}

// ---- 檔案匯入 ----
async function readRows(file) {
  if (/\.csv$/i.test(file.name)) {
    const buf = await file.arrayBuffer();
    try { return parseCSV(new TextDecoder('utf-8', { fatal: true }).decode(buf)); }
    catch { return parseCSV(new TextDecoder('big5').decode(buf)); } // 台灣版 Excel 另存的 CSV
  }
  if (!/\.xlsx$/i.test(file.name)) throw new Error('只能讀取 PDF、.xlsx 或 .csv 檔。舊的 .xls 請先另存成 .xlsx。');
  const r = await readXlsxFile(file);
  return r[0]?.data || r; // 只讀第一個工作表
}
// ---- 讀取 PDF ----
const pdfLib = () => globalThis.pdfjsLib ? Promise.resolve(pdfjsLib) : new Promise((ok, no) => { // 1.7 MB，用到才載入
  const s = document.createElement('script'); s.src = 'vendor/pdf.js'; s.onload = () => ok(pdfjsLib); s.onerror = () => { s.remove(); no(new Error('PDF 讀取程式載入失敗，請重新整理再試一次')); }; document.head.append(s);
});
// 每一頁是一位學生；可填寫的 PDF 整份是一位。shortcut: 沒有附 CMap，少數沒內嵌字型的舊 PDF 會讀不到中文，會改成對照輸入
async function readPdf(file) {
  const lib = await pdfLib(); let doc;
  try { doc = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false, verbosity: 0 }).promise; }
  catch (e) { throw new Error(`${file.name}：${e.name === 'PasswordException' ? '有密碼保護，請先解除密碼' : '不是正常的 PDF 檔'}`); }
  if (doc.numPages > 50) throw new Error(`${file.name} 超過 50 頁，請分成幾個檔案`);
  const pages = [], values = {};
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n), top = page.view[3], notes = await page.getAnnotations();
    for (const a of notes) if (a.subtype === 'Widget' && a.fieldName) { if (a.checkBox) { if (a.fieldValue && a.fieldValue !== 'Off') values[a.fieldName] = true; } else if (typeof a.fieldValue === 'string' && a.fieldValue.trim()) values[a.fieldName] = a.fieldValue; }
    const items = (await page.getTextContent()).items.filter(i => i.str).map(i => ({ x: i.transform[4], y: top - i.transform[5], w: i.width, str: i.str }));
    for (const a of notes) if (a.subtype === 'FreeText') items.push({ x: a.rect[0], y: top - a.rect[1] - 3, w: a.rect[2] - a.rect[0], str: a.contentsObj?.str || '' }); // 用「加入文字」打上去的
    pages.push({ page, line: doc.numPages > 1 ? `${file.name} 第 ${n} 頁` : file.name, row: textRow(items) });
  }
  const row = formRow(values);
  return row.some(Boolean) ? [{ page: pages[0].page, line: file.name, row }] : pages;
}
async function importFile(files) {
  try {
    const pdfs = files.filter(f => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
    if (!pdfs.length) pending = checkImport(db, await readRows(files[0]));
    else {
      if (pdfs.length < files.length) throw new Error('PDF 和 Excel 請分開讀取。');
      toast('正在讀取 PDF…');
      const got = []; for (const f of pdfs) got.push(...await readPdf(f));
      const text = got.filter(g => g.row), read = checkImport(db, [Object.keys(COLUMNS), ...text.map(g => g.row)]);
      pending = got.map(({ page, line, row }) => ({ ...(row ? read[text.findIndex(t => t.row === row)] : { data: {}, extra: { subjectIds: [], slots: '' }, errors: ['讀不到打字的內容，可能是手寫、掃描或空白的填寫單'] }), page, line }));
      if ($('#toast').matches(':popover-open')) $('#toast').hidePopover();
    }
  } catch (e) { return dialog('無法讀取檔案', `<p>${esc(e.message)}</p>`); }
  pending.length === 1 && canFix(pending[0]) ? fixDraft(0) : showImport();
}
const canFix = r => r.page && r.errors.length && !r.errors.some(e => e.includes('已存在'));
let fixing = false; // 正在對照輸入：取消時回到清單
async function fixDraft(i) {
  const r = pending[i]; editStudent(null, r); $('#dlg').className = 'wide'; fixing = true;
  const c = $('.paper canvas'), base = r.page.getViewport({ scale: 1 }), v = r.page.getViewport({ scale: Math.min(3, 1400 / base.width) }); c.width = v.width; c.height = v.height;
  await r.page.render({ canvasContext: c.getContext('2d'), viewport: v }).promise;
}
function nextDraft(r) { // 存好一位：還有其他人就回到清單
  fixing = false; pending = pending.filter(p => p !== r); if (pending.length) showImport(); return pending.length > 0;
}
function showImport() {
  fixing = false;
  const good = pending.filter(r => !r.errors.length), bad = pending.length - good.length;
  const name = new Map(subjectList());
  dialog('確認匯入內容', `<p>${good.length} 位可以匯入${bad ? `，<span class="red">${bad} 位有問題，不會匯入</span>` : ''}。${good.length && good[0].page ? '請先核對內容；勾選的項目如果是空的，代表沒有讀到。' : ''}</p>` +
    table([pending[0]?.page ? '檔案' : '列', '姓名', '出生日期', '學校年級', '家長', '入會日期', '堂數', '科目', '可上課時段', '檢查結果'], pending.map((r, i) => { const { line, data: d, extra, errors } = r; return [esc(line), `<span class="nw">${esc(d.name)}</span>`, `<span class="nw">${esc(d.birthday)}</span>`, `${esc(d.school)} ${esc(d.grade)}`, `${esc(d.guardian)} ${esc(d.guardian_phone)}`, esc(d.enroll_date),
      extra.plan ? `${extra.plan.lessons} 堂` : '', esc(extra.subjectIds.map(c => name.get(c)).join('、')), esc(extra.slots), errors.length ? `<span class="red">${esc(errors.join('；'))}</span>${canFix(r) ? ` <button type="button" data-act="fix" data-id="${i}">對照輸入</button>` : ''}` : '可匯入']; }), '檔案裡沒有學生資料。'),
    good.length ? () => {
      let ids; if (!commit(null, () => { ids = good.map(r => addStudent(db, r.data, r.extra)); })) return false;
      pending = pending.filter(canFix);
      dialog(`已匯入 ${ids.length} 位學生`, table(['學號', '姓名'], good.map((r, i) => [`<b>${ids[i]}</b>`, esc(r.data.name)])) + '<p>請把學號抄回紙本填寫單。</p>' + (pending.length ? `<p><button type="button" class="main" data-act="drafts">還有 ${pending.length} 位要對照輸入</button></p>` : ''));
      return false;
    } : null, `匯入 ${good.length} 位學生`, '', true);
}

// ---- 事件 ----
function download(bytes, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([bytes])); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const acts = {
  close: () => fixing && pending.length > 1 ? showImport() : $('#dlg').close(), fix: i => fixDraft(+i), drafts: () => showImport(),
  week: n => { ui.week = +n ? ui.week + +n : 0; render(); },
  'go-date': d => { ui.date = d; render(); },
  'edit-student': editStudent, 'edit-teacher': editTeacher, 'edit-subject': editSubject, 'edit-lesson': editLesson,
  password: passwordForm,
  alogout: () => { ui.admin = null; try { sessionStorage.removeItem('admin'); } catch {} render(); },
  'print-form': printForm, punch, 'edit-punch': punchForm,
  tick: (_, b) => { b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') !== 'true'); b.classList.remove('maybe'); },
  'clock-day': n => { ui.day = addDays(ui.day, +n); render(); },
  'salary-month': n => { const d = new Date(+ui.salary.slice(0, 4), +ui.salary.slice(5) - 1 + +n, 1); ui.salary = ymd(d).slice(0, 7); render(); },
  'pay-detail': payDetail, 'pay-self': () => payDetail(ui.tid), rate: rateForm,
  'del-punch': id => confirmDelete('刪除這筆打卡？', '刪除後無法復原。', () => db.run('DELETE FROM punches WHERE id=?', [id])),
  tlogout: () => { ui.tid = null; try { sessionStorage.removeItem('tid'); } catch {} render(); },
  shifts: () => shiftForm(), 'add-duty': () => dutyForm(), 'edit-duty': dutyForm, print: () => print(),
  'del-duty': k => confirmDelete('刪除這個行政班？', '老師這個時段會恢復成可以排課。', () => db.run('DELETE FROM duties WHERE teacher_id=? AND date=? AND start_time=?', k.split('|'))),
  arrange: arrangeForm, 'add-request': () => requestForm(), pick: () => requestForm(ui.sid), buy: () => buyForm(), 'buy-self': () => buyForm(ui.sid), plans: planForm,
  fill: j => { for (const [k, v] of Object.entries(JSON.parse(j))) $(`#dlg [name=${k}]`).value = v; },
  'del-student': id => confirmDelete(`刪除${esc(one(db, 'SELECT name FROM students WHERE id=?', [id]).name)}？`, '堂數、選科、上課和繳費紀錄會一起刪除，無法復原。學生離開時，建議把狀態改成「離班」。',
    () => { unseat(db, 'student_id=?', [id]); db.run('DELETE FROM students WHERE id=?', [id]); }),
  'del-subject': id => commit('已刪除', () => { if (one(db, 'SELECT 1 FROM lesson_students WHERE subject_id=?1 UNION SELECT 1 FROM requests WHERE subject_id=?1 UNION SELECT 1 FROM teacher_subjects WHERE subject_id=?1', [id])) throw new Error('還有老師、選科或課堂使用這個科目'); db.run('DELETE FROM subjects WHERE id=?', [id]); }) && $('#dlg').close(),
  'del-lesson': id => confirmDelete('刪除這堂課？', '學生的堂數會退回，點名紀錄會刪除。', () => unseat(db, 'lesson_id=?', [id])),
  'del-purchase': id => confirmDelete('刪除這張帳單？', '還沒有任何收款或折讓，刪除後無法復原。', () => db.run('DELETE FROM purchases WHERE id=? AND NOT EXISTS (SELECT 1 FROM entries WHERE purchase_id=purchases.id AND voided IS NULL)', [id])),
  profile: id => { ui.pid = id; try { sessionStorage.setItem('pid', id); } catch {} if (location.hash === '#profile') render(); else location.hash = 'profile'; },
  makeup: makeupForm, contact: contactForm, receive: receiveForm, bill: billForm, adjust: adjustForm, split: splitForm, 'edit-room': roomForm,
  waive: id => reasonForm('這次不補課？', '會從待補課清單移除，並留下原因。', '原因（必填）', w => commit('已標記不補課', () => { db.run('UPDATE makeups SET waived=? WHERE id=?', [w, id]); db.run("UPDATE changes SET status='已退回' WHERE makeup_id=? AND status='待核准'", [id]); }), '不補課'),
  void: id => reasonForm('作廢這筆紀錄？', '紀錄會保留並標成作廢，金額不再計算。', '原因（必填）', w => commit('已作廢', () => voidEntry(db, +id, w)), '作廢'),
  leave: v => { const [l, s] = v.split('|'); if (commit('已請假，並列入待補課', () => roll(db, +l, s, '請假'))) editLesson(l); },
  approve: id => commit('已核准，班表和點名都更新了', () => approveChange(db, +id)),
  reject: id => commit('已退回', () => db.run("UPDATE changes SET status='已退回' WHERE id=?", [id])),
  'close-case': id => commit('已結案', () => db.run("UPDATE contacts SET status='已結案' WHERE id=?", [id])),
  'del-room': n => commit('已刪除', () => { if (one(db, 'SELECT 1 FROM lessons WHERE room=?', [n])) throw new Error('還有課使用這個教室'); db.run('DELETE FROM rooms WHERE name=?', [n]); }) && $('#dlg').close(),
  range: d => { ui.to = today(); ui.from = d === 'm' ? today().slice(0, 8) + '01' : addDays(today(), -d); render(); },
  export: k => { const rows = EXPORTS[k][2](); rows.length ? download(toCSV(rows), EXPORTS[k][1] + '.csv') : toast('沒有資料可以匯出'); },
  unseat: v => { const [l, s] = v.split('|'); if (commit('已移出，堂數已退回', () => unseat(db, 'lesson_id=? AND student_id=?', [l, s]))) one(db, 'SELECT 1 FROM lessons WHERE id=?', [l]) ? editLesson(l) : $('#dlg').close(); },
  'drop-request': id => commit('已取消選科', () => db.run("UPDATE requests SET status='已取消' WHERE id=?", [id])),
  'all-present': () => commit('已全部標為出席', () => db.run("UPDATE lesson_students SET status='出席' WHERE status='已排' AND lesson_id IN (SELECT id FROM lessons WHERE date=?)", [ui.date])),
  logout: () => { ui.sid = null; try { sessionStorage.removeItem('sid'); } catch {} render(); },
  sql: () => {
    ui.sql = $('#sql').value; db.run('PRAGMA query_only=ON');
    try {
      const [r] = db.exec(ui.sql);
      $('#result').innerHTML = r ? table(r.columns.map(esc), r.values.slice(0, 200).map(v => v.map(esc))) + `<p class="mute">${r.values.length} 筆${r.values.length > 200 ? '，只顯示前 200 筆' : ''}</p>` : '<p class="mute">沒有資料。</p>';
    } catch (e) { $('#result').innerHTML = `<p class="red">${esc(/readonly/.test(e.message) ? '這裡只能查詢，不能修改資料。' : e.message)}</p>`; }
    finally { try { db.run('ROLLBACK'); } catch {} db.run('PRAGMA query_only=OFF'); }
  },
  backup: () => { download(db.export(), `cram-school-${today()}.sqlite`); db.run('PRAGMA foreign_keys=ON'); },
  old: () => download(old, 'cram-school-old.sqlite'),
  reset: () => dialog('重設為假資料？', '<p>目前所有資料都會被假資料取代，無法復原。需要保留的話，請先下載資料庫檔。</p>', () => { const keep = q('SELECT * FROM admins'); openDb(); db.run('DELETE FROM admins'); for (const a of keep) db.run('INSERT INTO admins VALUES (?,?,?)', [a.username, a.salt, a.hash]); save(); render(); toast('已重設，管理密碼不變'); }, '重設')
};
$('#dlg').addEventListener('close', () => { fixing = false; });
document.addEventListener('click', e => { const j = e.target.closest('[data-jump]'); if (j) { e.preventDefault(); return $('#' + j.dataset.jump).scrollIntoView(); } const b = e.target.closest('[data-act]'); if (b) acts[b.dataset.act](b.dataset.id, b); });
document.addEventListener('input', e => { if (e.target.id === 'search') { ui.search = e.target.value; $('#list').innerHTML = studentList(); } });
document.addEventListener('change', async e => {
  const t = e.target, file = t.files?.[0];
  if (t.id === 'status') { ui.status = t.value; $('#list').innerHTML = studentList(); }
  else if (t.id === 'k-from' || t.id === 'k-to') { if (t.value) ui[t.id.slice(2)] = t.value; if (ui.from > ui.to) [ui.from, ui.to] = [ui.to, ui.from]; render(); }
  else if (t.id === 'c-date') { if (t.value) ui.day = t.value; render(); }
  else if (t.id === 'tdemo') { const s = one(db, 'SELECT name,phone FROM teachers WHERE id=?', [t.value]); $('#t-name').value = s?.name || ''; $('#t-tel').value = s?.phone || ''; }
  else if (t.id === 'duty-file' && file) { t.value = ''; toast('正在讀取…'); readDuty(file).catch(e => dialog('無法讀取值班表', `<p>${esc(e.message)}</p>`)); }
  else if (t.id === 'shift-teacher') shiftForm(+t.value);
  else if (t.id === 'demo') { const s = one(db, 'SELECT id,birthday FROM students WHERE id=?', [t.value]); $('#l-id').value = s?.id || ''; $('#l-birthday').value = s?.birthday || ''; }
  else if (t.id === 'a-date') { if (t.value) ui.date = t.value; render(); }
  else if (t.id === 'pay') { ui.pay = t.value; render(); }
  else if (t.dataset.roll) { const [n, v] = [t.name, t.value]; commit(null, () => roll(db, +t.dataset.lesson, t.dataset.roll, v)) || render(); document.getElementsByName(n).forEach(r => r.checked && r.focus()); }
  else if (t.id === 'file' && file) { const files = [...t.files]; t.value = ''; importFile(files); }
  else if (t.id === 'restore' && file) {
    const bytes = new Uint8Array(await file.arrayBuffer()); t.value = '';
    dialog('還原資料庫？', `<p>目前的資料會被「${esc(file.name)}」取代。</p>`, () => { try { openDb(bytes); save(); render(); toast('已還原'); } catch { toast('這不是本系統的資料庫檔，資料沒有變動'); } }, '還原');
  }
});
document.addEventListener('submit', e => {
  if (e.target.id === 'alogin') {
    e.preventDefault();
    const f = new FormData(e.target), user = f.get('user').trim();
    return checkAdmin(db, user, f.get('pass')).then(ok => {
      if (!ok) { $('#a-pass').value = ''; return toast('帳號或密碼不正確'); }
      ui.admin = user; try { sessionStorage.setItem('admin', user); } catch {} render();
    }).catch(() => toast('這個瀏覽器無法檢查密碼。請用 https 網址或直接打開 index.html。'));
  }
  if (e.target.id === 'tlogin') {
    e.preventDefault();
    const f = new FormData(e.target), s = one(db, "SELECT id FROM teachers WHERE name=? AND phone=? AND status='在職'", [f.get('who').trim(), parsePhone(f.get('tel'))]);
    if (!s) return toast('姓名或電話不正確');
    ui.tid = s.id; try { sessionStorage.setItem('tid', s.id); } catch {} return render();
  }
  if (e.target.id !== 'login') return;
  e.preventDefault();
  const f = new FormData(e.target), s = one(db, 'SELECT id FROM students WHERE id=? AND birthday=?', [f.get('sid').trim().toUpperCase(), f.get('birthday')]);
  if (!s) return toast('學號或出生日期不正確');
  ui.sid = s.id; try { sessionStorage.setItem('sid', s.id); } catch {} render();
});
addEventListener('hashchange', () => { render(); scrollTo(0, 0); });

(async () => {
  try {
    SQL = await initSqlJs();
    const saved = await idb('readonly', s => s.get('db')).catch(() => null);
    old = await idb('readonly', s => s.get('db-v1')).catch(() => null);
    try {
      openDb(saved);
      const v = saved && one(new SQL.Database(saved), 'PRAGMA user_version').user_version;
      if (saved && v < 8) { old = saved; await idb('readwrite', s => s.put(saved, 'db-v1')).catch(() => {}); } // 升級前的原檔留一份，可以下載
      if (v !== 9) save();
    }
    catch { // 第一版的資料結構不同：原檔另存，不覆蓋
      old = saved; await idb('readwrite', s => s.put(saved, 'db-v1'));
      openDb(); save(); toast('系統已改版，改版前的資料可以在「資料庫」下載');
    }
    render();
  } catch (e) { $('#main').innerHTML = `<h2>無法開啟資料庫</h2><p class="red">${esc(e.message)}</p>`; }
})();
