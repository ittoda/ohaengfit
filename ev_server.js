// 12월 출석·초대 이벤트 (서버) — 세 앱 공통
// 출석: 이벤트 기간에 출석체크한 날 수 (하루 1번) / 초대: 처음 Pi 로그인한 친구가 내 아이디를 입력하면 1명
const EV = '2026-12', START = '2026-12-01', END = '2027-01-06', END_AT = '2027-01-06 16:59'; // 해커톤 마감 (한국 시간 1월 6일 오후 4:59)
const kstAt = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' '), kst = () => kstAt().slice(0, 10);
const OFF = () => /^(off|0|false|no)$/i.test(String(process.env.EVENT || '').trim()); // Render에 EVENT=off 넣으면 화면에서 숨겨요 (기록은 계속)
const tb = () => (2e9 - Math.floor(Date.now() / 1000)) / 1e10; // 동점이면 먼저 도달한 사람이 앞으로
const PAY_AT = '2027-01-07 12:00'; // 상품(앱 보상)은 1월 7일 낮 12시(한국 시간)부터, 로그인해서 이벤트 창을 열면 자동으로 들어가요. 그 전에 /evadmin 으로 부정 참여를 확인해요
const EXCL = () => String(process.env.EV_EX || '').toLowerCase().split(/[\s,]+/).filter(Boolean); // Render 환경변수 EV_EX=pi아이디1,pi아이디2 → 보상에서 빼요
module.exports = function makeEvent({ redis, P, existed, statsKey, reward }) {
  const R = c => { try { return Promise.resolve(redis(c)).catch(() => null) } catch (e) { return Promise.resolve(null) } };
  const K = s => P + 'ev:' + EV + ':' + s;
  const live = () => { const d = kstAt(); return d >= START && d <= END_AT };
  async function bump(z, uid) { const s = Number(await R(['ZSCORE', K(z), uid]) || 0); await R(['ZADD', K(z), String(Math.floor(s) + 1 + tb()), uid]) }
  const mask = n => { n = String(n || 'pioneer'); return n.length <= 3 ? n[0] + '**' : n.slice(0, Math.ceil(n.length / 2)) + '*'.repeat(Math.min(4, Math.floor(n.length / 2))) };
  // 로그인할 때마다 (Pi 서버로 확인한 직후, 앱이 다른 기록을 만들기 전에) 불러요
  async function seen(uid, name) {
    if (!uid) return;
    if (name) { R(['HSET', P + 'ev:nm', uid, String(name)]); R(['HSET', P + 'ev:un', String(name).toLowerCase(), uid]) }
    const first = await R(['SET', P + 'ev:seen:' + uid, '1', 'NX']); if (first !== 'OK') return;
    let old = true; try { old = await existed(uid) } catch (e) {}
    if (!old && live()) await R(['SET', K('new:' + uid), '1', 'EX', String(20 * 86400)]); // 이 앱을 처음 쓰는 사람
  }
  async function att(uid) { // 출석체크한 날 (하루 1번만 세요)
    if (!uid || !live()) return;
    const a = await R(['SADD', K('d:' + uid), kst()]); if (Number(a) === 1) await bump('att', uid);
  }
  async function refer(uid, code) {
    if (!live()) return 'ended';
    code = String(code || '').trim().replace(/^@/, '').toLowerCase(); if (!code) return 'nouser';
    if (await R(['GET', K('by:' + uid)])) return 'already';
    if (!Number(await R(['EXISTS', K('new:' + uid)]))) return 'notnew';
    const inv = await R(['HGET', P + 'ev:un', code]); if (!inv) return 'nouser';
    if (inv === uid) return 'self';
    if ((await R(['SET', K('by:' + uid), inv, 'NX'])) !== 'OK') return 'already';
    await bump('inv', inv); return 'ok';
  }
  async function top(z, uid, full) {
    const raw = (await R(['ZREVRANGE', K(z), '0', '99', 'WITHSCORES'])) || [];
    const ids = [], out = []; for (let i = 0; i < raw.length; i += 2) { ids.push(raw[i]); out.push({ s: Math.floor(Number(raw[i + 1])) }) }
    const nm = ids.length ? ((await R(['HMGET', P + 'ev:nm', ...ids])) || []) : [];
    out.forEach((t, i) => { t.n = full ? (nm[i] || ids[i]) : mask(nm[i]); if (uid && ids[i] === uid) t.me = true });
    return out;
  }
  async function mine(z, uid) { const s = await R(['ZSCORE', K(z), uid]); const r = await R(['ZREVRANK', K(z), uid]); return { s: s == null ? 0 : Math.floor(Number(s)), r: r == null ? null : Number(r) + 1 } }
  // 상품: Pi 추첨 대신 앱 보상, 조건을 채운 모두에게. reward = { u: 'pt'|'sun', a: [개근, 성실, 초대1위, 2~3위, 4~10위, 초대3명+], give(uid, n) }
  async function due(uid) {
    if (!reward) return 0; const a = reward.a;
    const [at, iv] = await Promise.all([mine('att', uid), mine('inv', uid)]);
    let n = at.s >= 37 ? a[0] : at.s >= 25 ? a[1] : 0;
    if (iv.s > 0 && iv.r) n += iv.r === 1 ? a[2] : iv.r <= 3 ? a[3] : iv.r <= 10 ? a[4] : 0;
    if (iv.s >= 3) n += a[5];
    return n;
  }
  async function claim(uid) {
    if (!reward || !uid || kstAt() < PAY_AT) return null;
    const got = await R(['GET', K('got:' + uid)]); if (got != null) return Number(got);
    const nm = String((await R(['HGET', P + 'ev:nm', uid])) || '').toLowerCase(); if (nm && EXCL().includes(nm)) return 0;
    const n = await due(uid);
    if ((await R(['SET', K('got:' + uid), String(n), 'NX'])) !== 'OK') return Number(await R(['GET', K('got:' + uid)])) || 0;
    if (n > 0) { try { await reward.give(uid, n) } catch (e) { await R(['DEL', K('got:' + uid)]); return null } }
    return n;
  }
  async function api(uid, q) { // POST /ev {token, ref?}
    const o = { ok: true, live: live(), start: START, end: END, off: OFF() }; if (reward) o.pz = { u: reward.u, a: reward.a };
    if (o.off) return o;
    if (uid && q && q.ref) o.ref = await refer(uid, q.ref);
    if (uid) {
      const [a, v, name, by, nw] = await Promise.all([mine('att', uid), mine('inv', uid), R(['HGET', P + 'ev:nm', uid]), R(['GET', K('by:' + uid)]), R(['EXISTS', K('new:' + uid)])]);
      o.my = { name: name || '', att: a.s, attR: a.r, inv: v.s, invR: v.r, canRef: live() && !by && !!Number(nw), by: by ? mask(await R(['HGET', P + 'ev:nm', by])) : '' };
      const g = await claim(uid).catch(() => null); if (g) o.my.got = g;
    }
    [o.att, o.inv] = await Promise.all([top('att', uid), top('inv', uid)]);
    return o;
  }
  async function elig(z, min) { const ids = (await R(['ZRANGEBYSCORE', K(z), String(min), '+inf'])) || []; const nm = ids.length ? ((await R(['HMGET', P + 'ev:nm', ...ids])) || []) : []; return ids.map((x, i) => nm[i] || x) }
  async function admin(key) { // 사장님용 (아이디 전부 보임): /evadmin?key=통계키
    if (key !== statsKey) return null;
    const [a, v, e37, e25, e3] = await Promise.all([top('att', null, true), top('inv', null, true), elig('att', 37), elig('att', 25), elig('inv', 3)]);
    const el = (t, l) => `<h2>${t} — ${l.length}명</h2><p style="word-break:break-all">${l.map(x => String(x).replace(/[<>&]/g, '')).join(', ') || '아직 없어요'}</p>`;
    const row = (t, i, u) => `<tr><td>${i + 1}</td><td>${String(t.n).replace(/[<>&]/g, '')}</td><td>${t.s}${u}</td></tr>`;
    return `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>12월 이벤트 순위</title>
<style>body{font-family:system-ui,sans-serif;margin:16px;color:#222}table{border-collapse:collapse;width:100%;margin-bottom:24px}td,th{border-bottom:1px solid #ddd;padding:6px;text-align:left;font-size:14px}h2{font-size:17px}</style>
<h1 style="font-size:20px">출석·초대 이벤트 (${START} ~ ${END_AT}, 한국 시간)</h1><p>지금 ${live() ? '진행 중' : '진행 중 아님'} · 화면 ${OFF() ? '숨김 (EVENT=off)' : '보임'} · 지금 ${kstAt()}</p><p>상품: 앱 보상 ${reward ? reward.a.join(' / ') : '-'} (개근 / 성실 / 초대 1위 / 2~3위 / 4~10위 / 초대 3명+) · ${PAY_AT}부터 자동 지급 · 제외(EV_EX): ${EXCL().join(', ') || '없음'}</p>${el('🗓 개근상 받을 분 (37일 모두 출석)', e37)}${el('🗓 성실상 받을 분 (25일 이상, 개근 제외)', e25.filter(x => !e37.includes(x)))}${el('👥 초대 참여상 받을 분 (3명 이상 초대)', e3)}
<h2>출석 순위 (상위 100)</h2><table><tr><th>순위</th><th>Pi 아이디</th><th>출석</th></tr>${a.map((t, i) => row(t, i, '일')).join('') || '<tr><td colspan=3>아직 없어요</td></tr>'}</table>
<h2>초대 순위 (상위 100)</h2><table><tr><th>순위</th><th>Pi 아이디</th><th>초대</th></tr>${v.map((t, i) => row(t, i, '명')).join('') || '<tr><td colspan=3>아직 없어요</td></tr>'}</table>
<p style="color:#888;font-size:12px">같은 점수면 그 숫자에 먼저 도달한 사람이 앞 순위예요.</p>`;
  }
  return { seen, att, api, admin, live };
};
