import express from 'express';
import cors from 'cors';
import { createClient } from '@supabase/supabase-js';
import { Server } from 'socket.io';
import http from 'http';
import dotenv from 'dotenv';
import { nanoid } from 'nanoid';
import crypto from 'crypto';

dotenv.config();

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*", methods: ["GET","POST"] },
  pingInterval: 25000,
  pingTimeout: 60000,
  // Mang chap chon <2 phut: Socket.IO tu resume socket cu, khong can join-room lai
  connectionStateRecovery: { maxDisconnectionDuration: 2 * 60 * 1000 }
});

app.use(cors({ origin: true, credentials: true })); // GATED APP: phai reflect origin + credentials de fetch signed-url cross-site (Blogger -> Render) khong bi chan
app.use(express.json());

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
const DEPOSIT_BANK_INFO = {
  bank: 'BIDV',
  account: '96247DV7M8',
  holder: 'VU TRUNG THANH'
};
const DEPOSIT_BANK = DEPOSIT_BANK_INFO;

// ===================== TELEGRAM NOTIFY =====================
// Gui thong bao ve group Telegram. Fire-and-forget: khong bao gio lam cham
// hay that bai request chinh, loi chi log.
const TELEGRAM_TOKEN = process.env.TELEGRAM_TOKEN || '8205697874:AAHi7OGHg46Ii_cXY3IzcW4KvgfurX-YDCo';
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID || '-5469548109';
function escapeHtml(s){
  return String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}
function getClientIp(req){
  try{
    const fwd = (req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if(fwd) return fwd;
    const ip = req.ip || req.socket?.remoteAddress || '';
    return String(ip).replace(/^::ffff:/, '') || 'unknown';
  }catch(e){ return 'unknown'; }
}
function getDomain(req, fallback){
  try{
    if(fallback) return String(fallback);
    const origin = req.headers.origin || req.headers.referer || '';
    if(origin){ try{ return new URL(origin).hostname; }catch(e){ return origin; } }
    return req.hostname || 'unknown';
  }catch(e){ return fallback || 'unknown'; }
}
function formatVnTime(d){
  try{
    return new Intl.DateTimeFormat('vi-VN', {timeZone:'Asia/Ho_Chi_Minh', day:'2-digit', month:'2-digit', year:'numeric', hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:false}).format(d || new Date());
  }catch(e){ return (d || new Date()).toISOString(); }
}
// ===== SITE GATE: MAT KHAU THEO NGAY CHO KHACH CHUA LOGIN =====
// Quy tac: <thu VN 2 so><ngay 2 so><thang 2 so>. Thu VN: CN=01, T2=02, T3=03, T4=04, T5=05, T6=06, T7=07.
// VD: T6 ngay 11 thang 12 => 061112. Chi server tinh, khong tra mat khau ve client.
// Gio lay theo Asia/Ho_Chi_Minh de khop gio VN du server dat o dau.
function getSitePasswordForDate(d){
  try{
    const date = d || new Date();
    const parts = new Intl.DateTimeFormat('en-GB', {timeZone:'Asia/Ho_Chi_Minh', weekday:'short', day:'2-digit', month:'2-digit'}).formatToParts(date);
    const get = (t)=>{ const p = parts.find((x)=>x.type===t); return p ? p.value : ''; };
    const wdMap = {Sun:'01', Mon:'02', Tue:'03', Wed:'04', Thu:'05', Fri:'06', Sat:'07'};
    const wd = wdMap[get('weekday')] || '01';
    return wd + get('day') + get('month');
  }catch(e){
    const date = d || new Date();
    const wd = String(date.getDay() + 1).padStart(2,'0');
    return wd + String(date.getDate()).padStart(2,'0') + String(date.getMonth() + 1).padStart(2,'0');
  }
}
function isSitePasswordValid(pw){
  if(typeof pw !== 'string') return false;
  const input = pw.trim();
  if(!input) return false;
  const expected = getSitePasswordForDate(new Date());
  try{
    if(input.length !== expected.length) return false;
    return crypto.timingSafeEqual(Buffer.from(input), Buffer.from(expected));
  }catch(e){ return input === expected; }
}
// ===== GATED APP.JS TREN SUPABASE (file tach rieng) =====
// app.js up len Supabase Storage bucket PRIVATE (khong public).
// Server chi cap signed URL ngan han (120s) sau khi:
//  (1) nhap dung mat khau ngay o siteGateInput, hoac
//  (2) da co Supabase session hop le (da login).
// Client fetch signed URL roi chay app.js qua Blob. Doan duoc URL cu cung khong tai duoc
// vi het han / khong co token, va bucket PRIVATE khong cho truy cap public.
// Cau hinh: SUPABASE_APP_BUCKET (mac dinh 'app'), SUPABASE_APP_PATH (mac dinh 'app.js'), SUPABASE_GAME_PATH (mac dinh 'game-main.js')
const SUPABASE_APP_BUCKET = process.env.SUPABASE_APP_BUCKET || 'app';
const SUPABASE_APP_PATH = process.env.SUPABASE_APP_PATH || 'app.js';
const SUPABASE_GAME_PATH = process.env.SUPABASE_GAME_PATH || 'game-main.js';
async function getSignedAppUrl(){
  try{
    const {data, error} = await supabase.storage.from(SUPABASE_APP_BUCKET).createSignedUrl(SUPABASE_APP_PATH, 120);
    if(error) throw error;
    if(!data || !data.signedUrl) throw new Error('Khong tao duoc signed URL');
    return data.signedUrl;
  }catch(e){
    console.log('[APP-JS] createSignedUrl fail:', e.message);
    return null;
  }
}
async function getSignedGameUrl(){
  try{
    const {data, error} = await supabase.storage.from(SUPABASE_APP_BUCKET).createSignedUrl(SUPABASE_GAME_PATH, 120);
    if(error) throw error;
    if(!data || !data.signedUrl) throw new Error('Khong tao duoc signed URL cho game-main.js');
    return data.signedUrl;
  }catch(e){
    console.log('[GAME-MAIN] createSignedUrl fail:', e.message);
    return null;
  }
}
app.post('/api/site-password/verify', async (req,res)=>{
  try{
    const pw = (req.body && req.body.password) || (req.body && req.body.pass) || '';
    if(!isSitePasswordValid(pw)) return res.status(401).json({ok:false, error:'Sai mat khau'});
    const signedUrl = await getSignedAppUrl();
    if(!signedUrl) return res.status(500).json({ok:false, error:'App chua duoc upload len Supabase hoac sai SUPABASE_APP_BUCKET / SUPABASE_APP_PATH'});
    // GAME-MAIN: tra them gameSignedUrl de client tai 1 lan, khoi goi them request.
    // Neu chua upload game-main.js thi tra null, client se tu fallback goi /api/app/game-signed-url
    // va chi warn, khong lam hong cong / app.js.
    const gameSignedUrl = await getSignedGameUrl();
    if(!gameSignedUrl) console.log('[GAME-MAIN] verify: chua co game-main.js trong bucket, client se fallback /api/app/game-signed-url');
    return res.json({ok:true, signedUrl, gameSignedUrl: gameSignedUrl || null});
  }catch(e){ return res.status(401).json({ok:false, error:'Sai mat khau'}); }
});
// Da login: khong can nhap pass cong, chi can Supabase access_token hop le de lay signed URL.
app.get('/api/app/signed-url', async (req,res)=>{
  try{
    const auth = req.headers.authorization || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if(!token) return res.status(401).json({ok:false, error:'Thieu token'});
    const {data, error} = await supabase.auth.getUser(token);
    if(error || !data || !data.user) return res.status(401).json({ok:false, error:'Session khong hop le'});
    const signedUrl = await getSignedAppUrl();
    if(!signedUrl) return res.status(500).json({ok:false, error:'App chua duoc upload len Supabase hoac sai SUPABASE_APP_BUCKET / SUPABASE_APP_PATH'});
    return res.json({ok:true, signedUrl});
  }catch(e){ return res.status(401).json({ok:false, error:'Session khong hop le'}); }
});
// GAME-MAIN: cap signed URL cho game-main.js (toan bo game logic tach khoi Theme).
// Dung cho truong hop da login (auto-load) hoac khi verify khong tra gameSignedUrl.
// Client (Theme TRACKING-ONLY) goi endpoint nay qua tryLoadGameMain().
app.get('/api/app/game-signed-url', async (req,res)=>{
  try{
    const auth = req.headers.authorization || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if(!token) return res.status(401).json({ok:false, error:'Thieu token'});
    const {data, error} = await supabase.auth.getUser(token);
    if(error || !data || !data.user) return res.status(401).json({ok:false, error:'Session khong hop le'});
    const gameSignedUrl = await getSignedGameUrl();
    if(!gameSignedUrl) return res.status(500).json({ok:false, error:'Game-main chua duoc upload len Supabase hoac sai SUPABASE_APP_BUCKET / SUPABASE_GAME_PATH'});
    return res.json({ok:true, signedUrl: gameSignedUrl, gameSignedUrl});
  }catch(e){ return res.status(401).json({ok:false, error:'Session khong hop le'}); }
});
// Theo doi cac lenh rut da bao Telegram thanh cong -> watcher khong gui trung.
// Chi luu trong RAM: restart server se preload lai lenh cu (xem ben duoi).
const notifiedWithdrawals = new Set();
async function sendTelegram(text){
  try{
    if(!TELEGRAM_TOKEN || !TELEGRAM_CHAT_ID){ console.log('[TELEGRAM] skip: thieu TELEGRAM_TOKEN / TELEGRAM_CHAT_ID'); return false; }
    const url = `https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`;
    const controller = new AbortController();
    const timer = setTimeout(()=>controller.abort(), 10000);
    let res;
    try{
      res = await fetch(url, {
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body: JSON.stringify({chat_id: TELEGRAM_CHAT_ID, text, parse_mode:'HTML', disable_web_page_preview:true}),
        signal: controller.signal
      });
    }finally{ clearTimeout(timer); }
    // FIX RUT TIEN MAT TIN: truoc day khong kiem tra response - Telegram tra 400
    // (loi parse HTML / rate limit) thi tin mat lang, khong co log. Gio log ro + retry.
    if(!res.ok){
      let body = '';
      try{ body = await res.text(); }catch(e){}
      console.log('[TELEGRAM] send fail HTTP ' + res.status + ': ' + String(body).slice(0,300));
      // Retry dang plain text (bo tag HTML) - dam bao tin van toi duoc neu loi do parse HTML
      try{
        const plain = String(text).replace(/<[^>]*>/g, '');
        const res2 = await fetch(url, {
          method:'POST',
          headers:{'Content-Type':'application/json'},
          body: JSON.stringify({chat_id: TELEGRAM_CHAT_ID, text: plain, disable_web_page_preview:true})
        });
        if(!res2.ok){
          let body2 = '';
          try{ body2 = await res2.text(); }catch(e){}
          console.log('[TELEGRAM] retry plain fail HTTP ' + res2.status + ': ' + String(body2).slice(0,300));
          return false;
        }
        console.log('[TELEGRAM] sent ok (retry plain)');
        return true;
      }catch(e2){ console.log('[TELEGRAM] retry fail:', e2.message); return false; }
    }
    console.log('[TELEGRAM] sent ok');
    return true;
  }catch(e){ console.log('[TELEGRAM] send fail:', e.message); return false; }
}
function notifyTelegram(text){ return sendTelegram(text).catch(()=>false); }

// API: Ghi nhan truy cap -> bao Telegram (client goi 1 lan / session trinh duyet)
app.post('/api/track-visit', async (req,res)=>{
  try{
    const {username, email, domain} = req.body || {};
    const name = (username || '').toString().trim() || 'Khách chưa đăng nhập';
    const mail = (email || '').toString().trim() || '—';
    notifyTelegram('👀 <b>CÓ NGƯỜI TRUY CẬP</b>\n👤 Tên: ' + escapeHtml(name) + '\n📧 Email: ' + escapeHtml(mail) + '\n🌐 IP: ' + escapeHtml(getClientIp(req)) + '\n🕐 Thời gian: ' + formatVnTime(new Date()) + '\n🔗 Domain: ' + escapeHtml(getDomain(req, domain)));
    res.json({ok:true});
  }catch(e){ res.json({ok:true}); }
});

// API: Ghi nhan user moi dang ky -> bao Telegram (client goi ngay sau signUp thanh cong)
app.post('/api/track-signup', async (req,res)=>{
  try{
    const {username, email, domain} = req.body || {};
    notifyTelegram('🆕 <b>USER MỚI ĐĂNG KÝ</b>\n👤 Tên: ' + escapeHtml(username || '—') + '\n📧 Email: ' + escapeHtml(email || '—') + '\n🌐 IP: ' + escapeHtml(getClientIp(req)) + '\n🕐 Thời gian: ' + formatVnTime(new Date()) + '\n🔗 Domain: ' + escapeHtml(getDomain(req, domain)));
    res.json({ok:true});
  }catch(e){ res.json({ok:true}); }
});


// ===================== MODULAR GAME SYSTEM - V3 UPGRADE =====================
// Thêm vào để hỗ trợ caro, bầu cua dùng chung ví
import fs from 'fs';
import path from 'path';

const GAME_FOLDER_MODULES = path.join(process.cwd(), 'games');
if(!fs.existsSync(GAME_FOLDER_MODULES)) fs.mkdirSync(GAME_FOLDER_MODULES, {recursive:true});

// Cache game list từ Appscript
let cachedGameList = null;
let cachedGameListTime = 0;
const GAME_LIST_TTL = 5*60*1000;

async function fetchGameModulesFromDrive(){
  if(cachedGameList && (Date.now()-cachedGameListTime)<GAME_LIST_TTL) return cachedGameList;
  try{
    const url = process.env.APPSCRIPT_GAMES_URL || process.env.APPSCRIPT_URL; // ưu tiên GAMES_URL cho game module
    if(!url) throw new Error('Missing APPSCRIPT_URL / APPSCRIPT_GAMES_URL');
    const resp = await fetch(url + '?action=modules');
    const data = await resp.json();
    if(data && data.ok && data.games){
      cachedGameList = data.games;
      cachedGameListTime = Date.now();
      return cachedGameList;
    }
  }catch(e){ console.log('[Modules] fetch error', e.message); }
  // fallback local
  const localGames=[];
  if(fs.existsSync(GAME_FOLDER_MODULES)){
    for(const dir of fs.readdirSync(GAME_FOLDER_MODULES)){
      const full=path.join(GAME_FOLDER_MODULES,dir);
      if(fs.statSync(full).isDirectory()){
        let meta={}; try{ meta=JSON.parse(fs.readFileSync(path.join(full,'meta.json'),'utf8')); }catch{}
        localGames.push({id:meta.id||dir, name:meta.name||dir, icon:meta.icon||'🎮', gameType:meta.gameType||dir, isLocal:true, minBet: meta.minBet||1000, maxBet: meta.maxBet||100000});
      }
    }
  }
  cachedGameList = [{id:'loto', name:'Loto Online', icon:'🎲', isBuiltIn:true, gameType:'loto', color:'#FFD700'}, ...localGames];
  cachedGameListTime = Date.now();
  return cachedGameList;
}

// Load HTML game từ Drive
async function loadGameHtmlFromDrive(fileId){
  try{
    const url = process.env.APPSCRIPT_GAMES_URL || process.env.APPSCRIPT_URL; // ưu tiên GAMES_URL cho game module
    const resp = await fetch(url + `?action=get&fileId=${fileId}&format=json`);
    const data = await resp.json();
    if(data && data.ok && data.html) return data.html;
    // thử raw html
    const r2 = await fetch(url + `?action=get&fileId=${fileId}`);
    const t = await r2.text();
    if(t && t.includes('<')) return t;
  }catch(e){ console.log('loadGameHtml error', e.message); }
  // fallback local file
  const localPath = path.join(GAME_FOLDER_MODULES, fileId, 'index.html');
  if(fs.existsSync(localPath)) return fs.readFileSync(localPath,'utf8');
  return null;
}

// Inject WalletBridge + Supabase Bridge vào HTML game module
function injectWalletBridgeForSupabase(rawHtml, gameId){
  const bridge = `
  <script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"></script>
  <script>
    window.GAME_ID = "${gameId}";
    window.SupabaseWallet = {
      async getProfile(){
        const token = localStorage.getItem('loto_token') || window.__PARENT_TOKEN__ || window.parent?.localStorage?.getItem('sb-access-token');
        return window.parent?.currentUser || null;
      },
      async placeBet(amount, meta){
        return new Promise((resolve,reject)=>{
          const reqId = Date.now()+'_'+Math.random();
          const handler = (e)=>{
            if(e.data && e.data.type==='BET_RESULT' && e.data.reqId===reqId){
              window.removeEventListener('message', handler);
              if(e.data.ok) resolve(e.data); else reject(new Error(e.data.error));
            }
          };
          window.addEventListener('message', handler);
          window.parent.postMessage({type:'GAME_BET', gameId:"${gameId}", amount, meta, reqId}, '*');
          setTimeout(()=>{ window.removeEventListener('message', handler); reject(new Error('Timeout')); }, 8000);
        });
      },
      async claimReward(amount, reason, meta){
        return new Promise((resolve,reject)=>{
          const reqId = Date.now()+'_'+Math.random();
          const handler = (e)=>{
            if(e.data && e.data.type==='REWARD_RESULT' && e.data.reqId===reqId){
              window.removeEventListener('message', handler);
              if(e.data.ok) resolve(e.data); else reject(new Error(e.data.error));
            }
          };
          window.addEventListener('message', handler);
          window.parent.postMessage({type:'GAME_REWARD', gameId:"${gameId}", amount, reason, meta, reqId}, '*');
          setTimeout(()=>{ window.removeEventListener('message', handler); reject(new Error('Timeout')); }, 8000);
        });
      },
      async getBalance(){
        const p = await this.getProfile();
        return p ? (p.balance + (p.demo_balance||0)) : 0;
      }
    };
    window.WalletBridge = window.SupabaseWallet;
    window.ParentAPI = window.SupabaseWallet;
    window.addEventListener('message', (e)=>{
      if(e.data?.type==='PARENT_TOKEN') window.__PARENT_TOKEN__=e.data.token;
      if(e.data?.type==='PARENT_USER') window.__PARENT_USER__=e.data.user;
      if(e.data?.type==='BALANCE_UPDATE'){ const el=document.getElementById('bal'); if(el) el.innerText=(e.data.balance||0).toLocaleString('vi-VN'); }
    });
  </script>`;
  if(rawHtml.includes('</head>')) return rawHtml.replace('</head>', bridge+'</head>');
  return bridge+rawHtml;
}

// ===== WALLET SERVICE DÙNG CHUNG SUPABASE =====
async function deductBalanceSupabase(userId, amount, gameId, roomId, description){
  amount = Number(amount);
  const {data: prof} = await supabase.from('profiles').select('balance, demo_balance, total_wagered').eq('id', userId).single();
  if(!prof) throw new Error('Profile not found');
  let newBal = prof.balance||0, newDemo = prof.demo_balance||0, deductedFrom='demo';
  let wagerToAdd = 0;
  if(newDemo >= amount){
    newDemo -= amount;
    // demo không tính vào tiến độ cược rút tiền
    await supabase.from('profiles').update({demo_balance:newDemo}).eq('id', userId);
  }else if((prof.balance||0) >= amount){
    newBal -= amount; deductedFrom='real';
    wagerToAdd = amount;
    await supabase.from('profiles').update({balance:newBal, total_wagered:(prof.total_wagered||0)+wagerToAdd}).eq('id', userId);
  }else{
    const need = amount - newDemo;
    if((prof.balance||0) >= need){
      const demoDeduct = newDemo; newDemo=0; newBal -= need;
      wagerToAdd = need; // chỉ tính phần tiền thật
      deductedFrom='mixed';
      await supabase.from('profiles').update({balance:newBal, demo_balance:newDemo, total_wagered:(prof.total_wagered||0)+wagerToAdd}).eq('id', userId);
    }else throw new Error('Không đủ xu. Bạn có '+(prof.balance+prof.demo_balance)+' xu');
  }
  await supabase.from('transactions').insert([{user_id:userId, type: deductedFrom==='real'?'lose':'lose_demo', amount:-amount, room_id:roomId, description: description||`Cược ${amount} game ${gameId}`}]);
  return {balance:newBal, demo_balance:newDemo, deductedFrom};
}

async function addRewardSupabase(userId, amount, gameId, roomId, description, isDemoWin=false){
  amount = Number(amount);
  const {data: prof} = await supabase.from('profiles').select('balance, demo_balance').eq('id', userId).single();
  if(!prof) throw new Error('Profile not found');
  // nếu trước đó cược bằng demo thì cộng vào demo, nếu cược real thì cộng real
  // đơn giản: cộng vào demo_balance nếu prof có demo, không thì real
  if(isDemoWin || (prof.demo_balance||0) >0){
    const newDemo = (prof.demo_balance||0)+amount;
    await supabase.from('profiles').update({demo_balance:newDemo}).eq('id', userId);
    await supabase.from('transactions').insert([{user_id:userId, type:'win_demo', amount, room_id:roomId, description: description||`Thắng ${amount} game ${gameId}`}]);
    return {balance: prof.balance, demo_balance:newDemo};
  }else{
    const newBal = (prof.balance||0)+amount;
    await supabase.from('profiles').update({balance:newBal}).eq('id', userId);
    await supabase.from('transactions').insert([{user_id:userId, type:'win', amount, room_id:roomId, description: description||`Thắng ${amount} game ${gameId}`}]);
    return {balance:newBal, demo_balance: prof.demo_balance};
  }
}



const APPSCRIPT_URL = process.env.APPSCRIPT_URL; // OTP URL - giữ nguyên để gửi OTP
const APPSCRIPT_GAMES_URL = process.env.APPSCRIPT_GAMES_URL || process.env.APPSCRIPT_URL; // Games URL

// Helper lay username tu profiles
async function getUsernameById(userId){
  try{
    const {data: profile} = await supabase.from('profiles').select('username, name, display_name').eq('id', userId).maybeSingle();
    if(profile){
      return profile.username || profile.name || profile.display_name || null;
    }
  }catch(e){ console.log('getUsername error', e.message); }
  return null;
}

async function getProfileById(userId){
  console.log('=== [getProfileById] START for', userId, '===');
  console.log('ENV check - SUPABASE_URL:', process.env.SUPABASE_URL ? 'SET ' + process.env.SUPABASE_URL.slice(0,30) : 'NOT SET');
  console.log('ENV check - SERVICE_KEY:', process.env.SUPABASE_SERVICE_KEY ? 'SET len=' + process.env.SUPABASE_SERVICE_KEY.length : 'NOT SET');
  try{
    // Test 1: Count all profiles to see if table accessible
    const {data: countData, error: countErr} = await supabase.from('profiles').select('id', {count:'exact'}).limit(1);
    console.log('[getProfileById] Test count - data:', countData?.length, 'error:', countErr?.message);

    // Test 2: Select specific profile
    const {data: profile, error: selErr} = await supabase.from('profiles').select('*').eq('id', userId).maybeSingle();
    if(selErr){
      console.log('[getProfileById] SELECT error:', JSON.stringify(selErr));
    } else {
      console.log('[getProfileById] SELECT result:', profile ? 'FOUND ' + profile.username + ' balance=' + profile.balance : 'NULL (not found)');
    }
    if(profile){
      return profile;
    }

    // If not found, try direct REST fetch as fallback to bypass supabase-js
    try{
      console.log('[getProfileById] Trying direct REST fetch...');
      const restUrl = process.env.SUPABASE_URL + '/rest/v1/profiles?id=eq.' + userId + '&select=*';
      const restResp = await fetch(restUrl, {
        headers: {
          'apikey': process.env.SUPABASE_SERVICE_KEY,
          'Authorization': 'Bearer ' + process.env.SUPABASE_SERVICE_KEY
        }
      });
      const restText = await restResp.text();
      console.log('[getProfileById] REST status', restResp.status, 'body', restText.slice(0,500));
      try{
        const restJson = JSON.parse(restText);
        if(Array.isArray(restJson) && restJson.length>0){
          console.log('[getProfileById] REST FOUND via direct fetch');
          return restJson[0];
        }
      }catch(e){}
    }catch(restEx){
      console.log('[getProfileById] REST fetch exception', restEx.message);
    }

    console.log('[getProfileById] Profile truly not found, attempting to CREATE real profile for', userId);
    
    // Get email from auth
    let email = null;
    let baseUsername = 'user_' + String(userId).slice(0,8);
    try{
      const {data: userData, error: authErr} = await supabase.auth.admin.getUserById(userId);
      if(authErr){
        console.log('[getProfileById] auth.admin.getUserById error:', authErr.message);
      } else {
        email = userData?.user?.email || null;
        // Uu tien username nguoi dung nhap luc dang ky (luu trong user_metadata) truoc khi fallback ve email prefix
        const metaName = (userData?.user?.user_metadata?.username || userData?.user?.user_metadata?.display_name || '').toString().trim();
        if(metaName){
          baseUsername = metaName.replace(/[^a-zA-Z0-9_]/g,'').slice(0,20) || baseUsername;
        } else if(email){
          baseUsername = email.split('@')[0].replace(/[^a-zA-Z0-9_]/g,'').slice(0,20) || baseUsername;
        }
        console.log('[getProfileById] Got auth email:', email, 'baseUsername:', baseUsername);
      }
    }catch(authEx){
      console.log('[getProfileById] auth exception:', authEx.message);
    }

    // Try insert with retries for duplicate username
    for(let attempt=0; attempt<5; attempt++){
      const tryUsername = attempt===0 ? baseUsername : baseUsername + '_' + Math.floor(Math.random()*100000);
      console.log('[getProfileById] INSERT attempt', attempt, 'username', tryUsername);
      try{
        const {data: newProfile, error: insErr} = await supabase.from('profiles').insert({
          id: userId,
          email: email,
          username: tryUsername,
          balance: 0,
          demo_balance: 100000,
          total_deposited: 0,
          total_wagered: 0,
          role: 'user'
        }).select().single();
        
        if(insErr){
          console.log('[getProfileById] INSERT fail attempt', attempt, ':', JSON.stringify(insErr));
          if(insErr.code === '23505' && attempt < 4) continue;
          if(attempt === 4){
            console.log('[getProfileById] All inserts failed, will return null to trigger detailed error');
            return null;
          }
          continue;
        }
        console.log('[getProfileById] INSERT SUCCESS', newProfile.id, newProfile.username);
        return newProfile;
      }catch(insEx){
        console.log('[getProfileById] INSERT exception attempt', attempt, ':', insEx.message);
      }
    }
    return null;
  }catch(e){ 
    console.log('[getProfileById] OUTER exception', e.message, e.stack?.slice(0,1000));
    return null;
  }
}

// ===== UTILS: Tạo vé Loto chuẩn Việt Nam =====
function generateLotoTicket() {
  const ticket = Array(3).fill(0).map(()=> Array(9).fill(null));
  const rowCounts = [0,0,0];
  
  for(let c=0;c<9;c++){
    let available = [0,1,2].filter(r=> rowCounts[r] < 5);
    available.sort((a,b)=> rowCounts[a]-rowCounts[b]);
    let minCount = rowCounts[available[0]];
    let candidates = available.filter(r=> rowCounts[r]===minCount);
    const r = candidates[Math.floor(Math.random()*candidates.length)];
    ticket[r][c] = getRandomInCol(c);
    rowCounts[r]++;
  }
  
  for(let r=0;r<3;r++){
    let needed = 5 - rowCounts[r];
    let attempts = 0;
    while(needed > 0 && attempts < 100){
      const c = Math.floor(Math.random()*9);
      if(ticket[r][c]===null){
        const colCount = (ticket[0][c]!==null?1:0)+(ticket[1][c]!==null?1:0)+(ticket[2][c]!==null?1:0);
        if(colCount >= 3){ attempts++; continue; }
        let val;
        let tries=0;
        do{
          val = getRandomInCol(c);
          tries++;
        }while(columnHas(ticket,val,c) && tries<30);
        ticket[r][c]=val;
        rowCounts[r]++;
        needed--;
      }
      attempts++;
    }
  }
  
  for(let c=0;c<9;c++){
    const vals = [];
    for(let r=0;r<3;r++) if(ticket[r][c]!==null) vals.push(ticket[r][c]);
    vals.sort((a,b)=>a-b);
    let idx=0;
    for(let r=0;r<3;r++) if(ticket[r][c]!==null) ticket[r][c]=vals[idx++];
  }
  
  for(let r=0;r<3;r++){
    const count = ticket[r].filter(v=>v!==null).length;
    if(count !== 5){
      return generateLotoTicket();
    }
  }
  
  return ticket;
}
function getRandomInCol(c){
  const ranges = [[1,9],[10,19],[20,29],[30,39],[40,49],[50,59],[60,69],[70,79],[80,90]];
  const [min,max] = ranges[c];
  return Math.floor(Math.random()*(max-min+1))+min;
}
function columnHas(ticket,val,c){
  for(let r=0;r<3;r++) if(ticket[r][c]===val) return true;
  return false;
}
// ===== VALIDATE VE LOTO: ve do client gui len phai dung luat nhu ve server tu sinh =====
// - 3 hang, 9 cot, moi hang dung 5 so, 4 o trong
// - Cot c chi duoc so trong khoang cua cot do: 0:1-9, 1:10-19, 2:20-29, 3:30-39, 4:40-49, 5:50-59, 6:60-69, 7:70-79, 8:80-90
// - Khong trung so trong toan ve, moi cot 1-3 so (giong generateLotoTicket)
// - Sai luat -> KHONG NHAN, khong tu doi ve cua nguoi choi. Chi tra loi, de client chon lai ve khac.
// - Ve dang choi cua nguoi choi KHONG BAO GIO bi tu doi: ham nay chi dung luc vao phong / doi ve.
function isValidLotoTicket(ticket){
  if(!Array.isArray(ticket) || ticket.length !== 3) return false;
  const ranges = [[1,9],[10,19],[20,29],[30,39],[40,49],[50,59],[60,69],[70,79],[80,90]];
  const seen = new Set();
  for(let r=0;r<3;r++){
    const row = ticket[r];
    if(!Array.isArray(row) || row.length !== 9) return false;
    let count = 0;
    for(let c=0;c<9;c++){
      const v = row[c];
      if(v === null || v === undefined) continue;
      if(typeof v !== 'number' || !Number.isInteger(v)) return false;
      const [min,max] = ranges[c];
      if(v < min || v > max) return false;
      if(seen.has(v)) return false;
      seen.add(v);
      count++;
    }
    if(count !== 5) return false;
  }
  for(let c=0;c<9;c++){
    let colCount = 0;
    for(let r=0;r<3;r++) if(ticket[r][c] !== null && ticket[r][c] !== undefined) colCount++;
    if(colCount < 1 || colCount > 3) return false;
  }
  if(seen.size !== 15) return false;
  return true;
}

// ===== VE CUNG MAU KHONG TRUNG SO (SAME-COLOR DISJOINT) =====
// Quy tac:
// - 1 ve = 3 hang x 9 cot, moi hang 5 so, moi cot 1-3 so, cot c chi chua so trong khoang cua cot do.
// - Cac ve CUNG MAU trong cung 1 dot sinh (vd: 1 lan goi /api/tickets/generate, hoac 1 phong solo,
//   hoac ve tu sinh khi vao phong) phai doi mot khong chung nhau BẤT KY con so nao, bat ke so do nam o hang nao.
//   Vi moi so chi thuoc 1 cot, nen dieu nay tu dong co nghia la tung cot cung khong trung:
//   VD cot 1-9 co 9 so: 3 ve hong thi chia nhau 1,2,3 / 4,5,6 / 7,8,9 (thu tu random, khong nhat thiet theo thu tu).
// - Ve KHAC MAU duoc trung so thoai mai.
// - Gioi han toan hoc: 1 ve = 15 so, ca bo 1-90 chi co 90 so -> toi da 6 ve cung mau moi doi mot khong trung.
//   Neu xin >6 ve cung mau, backend chia thanh cac dot (block) 6 ve: trong moi block thi khong trung,
//   block sau dung lai bo 1-90 moi nen co the trung voi block truoc (khong con cach nao khac ma van giu ve hop le).
// - Ve do CLIENT gui len (nguoi choi tu chon) KHONG bi chan o day: chi ve do SERVER tu sinh moi dam bao luat nay,
//   de khong lam vo flow chon ve cu. Ve tu sinh khi join/solo thi loai tru so cua ve cung mau da co trong phong.
const LOTO_COLUMN_RANGES = [[1,9],[10,19],[20,29],[30,39],[40,49],[50,59],[60,69],[70,79],[80,90]];
function getFullLotoPools(){
  return LOTO_COLUMN_RANGES.map(([min,max])=>{ const a=[]; for(let v=min;v<=max;v++) a.push(v); return a; });
}
function normalizeTicketColor(color){
  if(color === null || color === undefined) return '#00d2ff';
  const t = String(color).trim().toLowerCase();
  return t ? t : '#00d2ff';
}
function getTicketNumbers(ticket){
  const out = new Set();
  if(!Array.isArray(ticket)) return out;
  for(let r=0;r<ticket.length;r++){
    const row = ticket[r];
    if(!Array.isArray(row)) continue;
    for(let c=0;c<row.length;c++){
      const v = row[c];
      if(typeof v === 'number' && Number.isInteger(v)) out.add(v);
    }
  }
  return out;
}
function collectUsedNumbersByColor(playersOrTickets){
  // Nhan: mang row room_players ({ticket, ticket_color}) HOAC mang {ticket, color}.
  // Tra: Map<normalizedColor, Set<number>>
  const map = new Map();
  const add = (color, ticket)=>{
    if(!isValidLotoTicket(ticket)) return;
    const key = normalizeTicketColor(color);
    if(!map.has(key)) map.set(key, new Set());
    const set = map.get(key);
    for(const n of getTicketNumbers(ticket)) set.add(n);
  };
  for(const p of (playersOrTickets||[])){
    if(!p) continue;
    // Row DB: ticket co the la 1 ve hoac [ve1, ve2...], ticket_color tuong ung
    const entries = normalizePlayerTickets(p);
    if(entries && entries.length>0){
      for(const e of entries) add(e.color, e.ticket);
    } else if(p.ticket && p.color){
      add(p.color, p.ticket);
    }
  }
  return map;
}
function findSameColorDuplicates(list){
  // list: [{ticket, color}] -> tra [{number, color, ticketIndexes}] de debug / test. Rong = dat.
  const byColor = new Map(); // key -> Map<number, [idx]>
  const out = [];
  (list||[]).forEach((e, idx)=>{
    if(!e || !isValidLotoTicket(e.ticket)) return;
    const key = normalizeTicketColor(e.color);
    if(!byColor.has(key)) byColor.set(key, new Map());
    const m = byColor.get(key);
    for(const n of getTicketNumbers(e.ticket)){
      if(!m.has(n)) m.set(n, []);
      m.get(n).push(idx);
    }
  });
  for(const [color, m] of byColor){
    for(const [number, idxs] of m){
      if(idxs.length>1) out.push({number, color, ticketIndexes: idxs});
    }
  }
  return out;
}
function shuffleCopy(arr){
  const a = [...arr];
  for(let i=a.length-1;i>0;i--){
    const j = crypto.randomInt(i+1);
    const tmp = a[i]; a[i] = a[j]; a[j] = tmp;
  }
  return a;
}
function assignRowsForCounts(counts){
  // counts: [k0..k8], tong 15. Tra placement[9] = mang cac hang duoc chon cho cot do (da sort),
  // sao cho moi hang dung 5 so. Dung DFS + backtracking, khong gian rat nho (9 cot x 3 hang).
  const order = [0,1,2,3,4,5,6,7,8].sort((a,b)=> (counts[b]-counts[a]) || (Math.random()-0.5));
  const rowNeed = [5,5,5];
  const placement = Array(9).fill(null);
  const combosFor = (k)=>{
    if(k===0) return [[]];
    if(k===1) return shuffleCopy([[0],[1],[2]]);
    if(k===2) return shuffleCopy([[0,1],[0,2],[1,2]]);
    if(k===3) return [[0,1,2]];
    return [];
  };
  function dfs(pos){
    if(pos===order.length) return rowNeed[0]===0 && rowNeed[1]===0 && rowNeed[2]===0;
    const c = order[pos];
    const k = counts[c];
    for(const combo of combosFor(k)){
      let ok = true;
      for(const r of combo) if(rowNeed[r]<=0){ ok=false; break; }
      if(!ok) continue;
      for(const r of combo) rowNeed[r]--;
      placement[c] = [...combo].sort((a,b)=>a-b);
      if(dfs(pos+1)) return true;
      for(const r of combo) rowNeed[r]++;
      placement[c] = null;
    }
    return false;
  }
  if(!dfs(0)) return null;
  return placement;
}
function buildTicketFromColumnNumbers(colNumbers, placement){
  const ticket = Array(3).fill(0).map(()=> Array(9).fill(null));
  for(let c=0;c<9;c++){
    const nums = [...(colNumbers[c]||[])].sort((a,b)=>a-b);
    const rows = [...(placement[c]||[])].sort((a,b)=>a-b);
    for(let i=0;i<nums.length;i++) ticket[rows[i]][c] = nums[i];
  }
  return ticket;
}
function generateTicketFromPools(pools){
  // pools: [ [so kha dung cot 0], ..., [cot 8] ]. Tra 1 ve hop le dung SO trong pools, hoac null neu pools khong du.
  // Dung cho: ve don tu sinh + ve don loai tru so cung mau da co.
  for(let attempt=0; attempt<100; attempt++){
    if(!pools || pools.length!==9) return null;
    let feasible = true;
    for(let c=0;c<9;c++) if(!pools[c] || pools[c].length<1){ feasible=false; break; }
    if(!feasible) return null;
    const capacities = pools.map(pl=> Math.min(3, pl.length)-1); // so "extra" toi da them vao cot do (tren 1 co ban)
    const totalCap = capacities.reduce((a,b)=>a+b,0);
    if(totalCap < 6) return null; // khong du de dat 15 so (9 co ban + 6 extra)
    const counts = Array(9).fill(1);
    let extras = 6;
    const colOrder = shuffleCopy([0,1,2,3,4,5,6,7,8]);
    // Phan 6 extra vong tron cho deu, tranh don het vao 1-2 cot roi kẹt placement
    while(extras>0){
      let progressed = false;
      for(const c of colOrder){
        if(extras<=0) break;
        if(capacities[c]>0){ counts[c]++; capacities[c]--; extras--; progressed=true; }
      }
      if(!progressed) break;
    }
    if(extras>0) continue;
    // Chon so: xao pool moi cot, lay counts[c] so dau
    const colNumbers = [];
    for(let c=0;c<9;c++){
      const shuffled = shuffleCopy(pools[c]);
      colNumbers.push(shuffled.slice(0, counts[c]));
    }
    const placement = assignRowsForCounts(counts);
    if(!placement) continue;
    const ticket = buildTicketFromColumnNumbers(colNumbers, placement);
    if(isValidLotoTicket(ticket)) return ticket;
  }
  return null;
}
function solveSameColorCounts(count, targets){
  // Giai ma tran counts[count][9]: moi hang (ve) tong 15, moi cot tong = targets[c], moi o 1-3.
  // Bat dau tu 1 o moi o (tong hang 9, tong cot count), can them 6/ve, targets[c]-count /cot.
  for(let attempt=0; attempt<500; attempt++){
    const counts = Array(count).fill(0).map(()=> Array(9).fill(1));
    const rowNeed = Array(count).fill(6);
    const tokens = [];
    for(let c=0;c<9;c++) for(let k=0;k<targets[c]-count;k++) tokens.push(c);
    const shuffledTokens = shuffleCopy(tokens);
    let ok = true;
    for(const c of shuffledTokens){
      const candidates = shuffleCopy([0,1,2,3,4,5,6,7,8,9,10,11].slice(0,count)).filter(t=> rowNeed[t]>0 && counts[t][c]<3);
      if(candidates.length===0){ ok=false; break; }
      const t = candidates[0];
      counts[t][c]++; rowNeed[t]--;
    }
    if(!ok) continue;
    if(rowNeed.some(n=>n!==0)) continue;
    return counts;
  }
  return null;
}
function generateSameColorTicketSet(count){
  // Sinh `count` ve CUNG MAU, doi mot khong trung so. count<=6: 1 block. count>6: chia block 6 + phan du.
  if(!count || count<=0) return [];
  if(count>6){
    const out = [];
    let rest = count;
    while(rest>0){ const take = Math.min(6, rest); out.push(...generateSameColorTicketSet(take)); rest-=take; }
    return out;
  }
  if(count===1){
    const one = generateTicketFromPools(getFullLotoPools());
    return [one || generateLotoTicket()];
  }
  // targets: tong so moi cot phai dung trong ca nhom = 15*count.
  // count==6: bat buoc dung het bo 1-90 -> targets = kich thuoc pool tung cot.
  // count<6: chia deu 15*count cho 9 cot (chenh nhau toi da 1), luon <= pool nho nhat.
  let targets;
  if(count===6){
    targets = getFullLotoPools().map(pl=> pl.length);
  } else {
    const total = 15*count;
    const base = Math.floor(total/9);
    const rem = total - base*9;
    targets = Array(9).fill(0).map((_,c)=> base + (c<rem ? 1 : 0));
  }
  for(let attempt=0; attempt<50; attempt++){
    const counts = solveSameColorCounts(count, targets);
    if(!counts) continue;
    // Lay so: moi cot xao pool, lay targets[c] so, chia cho cac ve theo counts
    const perTicketColNumbers = Array(count).fill(0).map(()=> Array(9).fill(null));
    const pools = getFullLotoPools();
    for(let c=0;c<9;c++){
      const picked = shuffleCopy(pools[c]).slice(0, targets[c]);
      const shuffledPicked = shuffleCopy(picked);
      let ptr = 0;
      for(let t=0;t<count;t++){
        const k = counts[t][c];
        perTicketColNumbers[t][c] = shuffledPicked.slice(ptr, ptr+k);
        ptr += k;
      }
      if(ptr !== targets[c]) break;
    }
    const tickets = [];
    let allOk = true;
    for(let t=0;t<count;t++){
      const colNumbers = perTicketColNumbers[t];
      const placement = assignRowsForCounts(counts[t]);
      if(!placement){ allOk=false; break; }
      const ticket = buildTicketFromColumnNumbers(colNumbers, placement);
      if(!isValidLotoTicket(ticket)){ allOk=false; break; }
      tickets.push(ticket);
    }
    if(!allOk) continue;
    // Kiem tra chan doi mot khong trung (phong thu, dung ra da dam bao do chia so)
    const seen = new Set();
    let dup = false;
    for(const tk of tickets){
      for(const n of getTicketNumbers(tk)){ if(seen.has(n)){ dup=true; break; } seen.add(n); }
      if(dup) break;
    }
    if(!dup) return tickets;
  }
  // Fallback hiem: sinh tuan tu, ve sau loai tru ve truoc
  const out = [];
  const used = new Set();
  for(let i=0;i<count;i++){
    const tk = generateLotoTicketExcluding(used);
    out.push(tk);
    for(const n of getTicketNumbers(tk)) used.add(n);
  }
  return out;
}
function generateLotoTicketExcluding(used){
  // Sinh 1 ve tranh toan bo so trong `used` (Set / Array / null).
  // Neu pool con lai khong du lam ve hop le (vd cung mau da dung gan het 90 so) -> fallback:
  // sinh 200 ve thu, chon ve trung voi `used` it nhat (trung toi thieu, khong bao gio crash).
  const usedSet = new Set();
  if(used){
    if(used instanceof Set){ for(const n of used) usedSet.add(n); }
    else if(Array.isArray(used)){ for(const n of used) usedSet.add(n); }
  }
  if(usedSet.size===0) return generateLotoTicket();
  const pools = getFullLotoPools().map((pl)=> pl.filter(v=> !usedSet.has(v)));
  const ticket = generateTicketFromPools(pools);
  if(ticket) return ticket;
  let best = null;
  let bestOverlap = Infinity;
  for(let i=0;i<200;i++){
    const cand = generateLotoTicket();
    let overlap = 0;
    for(const n of getTicketNumbers(cand)) if(usedSet.has(n)) overlap++;
    if(overlap < bestOverlap){ bestOverlap = overlap; best = cand; if(overlap===0) break; }
  }
  return best || generateLotoTicket();
}
function generateTicketsForColors(colorsArray, excludedByColor){
  // colorsArray: [mau1, mau2, ...] theo thu tu muon tra. Tra [{ticket, color}] cung thu tu.
  // Moi nhom cung mau: doi mot khong trung so (qua generateSameColorTicketSet / generateLotoTicketExcluding).
  // excludedByColor (tuy chon): Map<normalizedColor, Set> - so cung mau da co san (vd trong phong),
  // ve moi cung phai tranh cac so nay (best-effort).
  const out = Array((colorsArray||[]).length).fill(null);
  const groups = new Map(); // normalizedColor -> [index]
  (colorsArray||[]).forEach((col, idx)=>{
    const key = normalizeTicketColor(col);
    if(!groups.has(key)) groups.set(key, []);
    groups.get(key).push(idx);
  });
  for(const [key, idxs] of groups){
    const excluded = (excludedByColor && excludedByColor.get(key)) ? excludedByColor.get(key) : null;
    const hasExcluded = excluded && excluded.size>0;
    if(!hasExcluded){
      // Chia block 6 de giu luat khi nhom >6 ve
      let pos = 0;
      while(pos < idxs.length){
        const take = Math.min(6, idxs.length - pos);
        const tickets = generateSameColorTicketSet(take);
        for(let k=0;k<take;k++){
          const idx = idxs[pos+k];
          out[idx] = {ticket: tickets[k], color: colorsArray[idx]};
        }
        pos += take;
      }
    } else {
      // Co so loai tru san: sinh tuan tu, ve sau tranh ca excluded + ve truoc cung mau
      const used = new Set(excluded);
      for(const idx of idxs){
        const tk = generateLotoTicketExcluding(used);
        out[idx] = {ticket: tk, color: colorsArray[idx]};
        for(const n of getTicketNumbers(tk)) used.add(n);
      }
    }
  }
  return out;
}

// ===== BO VE 36 - 6 MAU x 6 VE =====
// Bo co dinh theo yeu cau:
//   Hong (#ff007f) x 6, Vang (#FFD700) x 6, Cam (#ff6b35) x 6,
//   Tim (#9c27b0) x 6, Xanh (#00d2ff) x 6, Nau (#795548) x 6  =>  tong 36 ve.
// Luat:
//   - Moi ve 15 so, 3 hang x 9 cot, moi hang 5 so.
//   - 6 ve CUNG MAU gop lai dung het 1-90, doi mot khong trung so nao.
//   - Ve KHAC MAU trung so thoai mai (moi mau co bo 1-90 rieng).
// Thu tu tra: Hong 1-6, Vang 1-6, Cam 1-6, Tim 1-6, Xanh 1-6, Nau 1-6.
const TICKET_SET_36_COLORS = [
  {name: 'Hồng', color: '#ff007f'},
  {name: 'Vàng', color: '#FFD700'},
  {name: 'Cam', color: '#ff6b35'},
  {name: 'Tím', color: '#9c27b0'},
  {name: 'Xanh', color: '#00d2ff'},
  {name: 'Nâu', color: '#795548'},
];
function generate36TicketSet(excludedByColor){
  const colorsArray = [];
  const meta = [];
  TICKET_SET_36_COLORS.forEach((c, colorIndex)=>{
    for(let i=0;i<6;i++){
      colorsArray.push(c.color);
      meta.push({colorName: c.name, color: c.color, colorIndex, indexInColor: i+1});
    }
  });
  const generated = generateTicketsForColors(colorsArray, excludedByColor);
  return generated.map((g, i)=> ({
    ticket: g.ticket,
    color: g.color,
    colorName: meta[i].colorName,
    colorIndex: meta[i].colorIndex,
    indexInColor: meta[i].indexInColor,
  }));
}

// ===== BO VE 36 DUNG CHUNG CHO 1 PHONG =====
// 1 phong = 1 bo 36 ve duy nhat, server giu, tat ca may trong phong deu lay cung bo do.
// - Nguoi tao phong gui kem bo 36 ma minh vua chon (ticketPool) trong POST /api/rooms -> server luu lam bo chung.
// - Nguoi vao sau / doi ve: GET /api/tickets/generate-36?roomId=... luon tra ve bo chung da luu, KHONG sinh moi.
// - Phong cu (tao truoc ban fix, chua co bo luu): lan fetch dau tien sinh 1 bo moi va luu lai, cac lan sau tra cung bo do.
// - Chi luu RAM (khong them cot DB): server restart thi bo se sinh lai o lan fetch dau tien sau restart;
//   ve dang choi cua tung nguoi van giu nguyen (client tu them ve dang choi vao danh sach hien thi neu ve do khong co trong bo moi).
const roomTicketPools = new Map(); // roomId -> {tickets: [36 x {ticket,color,colorName,colorIndex,indexInColor}], createdAt}
function normalizePoolTicketEntry(e, fallbackIndex){
  try{
    if(!e) return null;
    const t = (e && e.ticket) ? e.ticket : e;
    if(!isValidLotoTicket(t)) return null;
    const col = (e && (e.color || e.ticketColor || e.ticket_color)) ? (e.color || e.ticketColor || e.ticket_color) : null;
    if(typeof col !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(col)) return null;
    let meta = null;
    for(let i=0;i<TICKET_SET_36_COLORS.length;i++){ if(TICKET_SET_36_COLORS[i].color.toLowerCase()===col.toLowerCase()){ meta = TICKET_SET_36_COLORS[i]; break; } }
    const idx = (typeof fallbackIndex==='number') ? fallbackIndex : 0;
    const colorIndex = (e && typeof e.colorIndex==='number') ? e.colorIndex : (meta ? TICKET_SET_36_COLORS.indexOf(meta) : Math.floor(idx/6));
    const indexInColor = (e && typeof e.indexInColor==='number') ? e.indexInColor : ((idx % 6)+1);
    return {ticket: t, color: col, colorName: (e && e.colorName) ? e.colorName : (meta ? meta.name : ''), colorIndex, indexInColor};
  }catch(e){ return null; }
}
function normalizeTicketPool(pool){
  if(!Array.isArray(pool)) return null;
  const out = [];
  const seen = new Set();
  for(let i=0;i<pool.length;i++){
    const n = normalizePoolTicketEntry(pool[i], i);
    if(!n) continue;
    const k = JSON.stringify(n.ticket);
    if(seen.has(k)) continue; // bo trung ve (cung so, cung vi tri)
    seen.add(k);
    out.push(n);
  }
  if(out.length!==36) return null; // phai du 36 ve hop le, khong trung -> khong nhan bo thieu / bo loi
  return out;
}
async function getOrCreateRoomTicketPool(roomId){
  if(!roomId) return null;
  const key = String(roomId);
  const existing = roomTicketPools.get(key);
  if(existing) return existing.tickets;
  const excluded = await collectExcludedByColorFromRoom(key);
  const tickets = generate36TicketSet(excluded);
  roomTicketPools.set(key, {tickets, createdAt: Date.now()});
  return tickets;
}
async function collectExcludedByColorFromRoom(roomId){
  if(!roomId) return null;
  try{
    const {data: _roomPlayers} = await supabase.from('room_players').select('ticket, ticket_color').eq('room_id', String(roomId));
    if(_roomPlayers && _roomPlayers.length>0) return collectUsedNumbersByColor(_roomPlayers);
  }catch(e){}
  return null;
}

// ===== MULTI-VE: 1 nguoi duoc chon nhieu ve, moi ve = 1 phan cuoc =====
// Luu tru: KHONG them cot DB moi. Ve luu trong cot `ticket` cu:
// - 1 ve: ticket = ve 3x9 nhu cu, ticket_color = string
// - N ve: ticket = [ve1, ve2, ...], ticket_color = [mau1, mau2, ...]
// Client gui: {tickets:[{ticket,color}...]} hoac {ticket, ticketColor} cu (1 ve).
// normalizePlayerTickets(p) luon tra [{ticket, color, index}] de moi cho dung chung.
function normalizePlayerTickets(p){
  if(!p) return [];
  try{
    if(Array.isArray(p.tickets) && p.tickets.length>0){
      const out=[];
      for(let i=0;i<p.tickets.length;i++){
        const e=p.tickets[i];
        if(!e) continue;
        const t = (e && e.ticket) ? e.ticket : e;
        const col = (e && (e.color||e.ticketColor||e.ticket_color)) ? (e.color||e.ticketColor||e.ticket_color) : (Array.isArray(p.ticket_color)? (p.ticket_color[i]||'#00d2ff') : (p.ticket_color||'#00d2ff'));
        if(isValidLotoTicket(t)) out.push({ticket:t, color:col, index:out.length});
      }
      if(out.length>0) return out;
    }
    const tk = p.ticket;
    if(Array.isArray(tk) && tk.length>0 && Array.isArray(tk[0]) && Array.isArray(tk[0][0])){
      // ticket = [ve1, ve2] (multi)
      const out=[];
      for(let i=0;i<tk.length;i++){
        if(!isValidLotoTicket(tk[i])) continue;
        const col = Array.isArray(p.ticket_color) ? (p.ticket_color[i]||'#00d2ff') : (p.ticket_color||'#00d2ff');
        out.push({ticket:tk[i], color:col, index:out.length});
      }
      if(out.length>0) return out;
    }
    if(isValidLotoTicket(tk)){
      return [{ticket:tk, color: p.ticket_color||'#00d2ff', index:0}];
    }
  }catch(e){}
  return [];
}
function getTicketCountForPlayer(p){ const n = normalizePlayerTickets(p).length; return n>0 ? n : 1; }
function getTotalTicketsForPlayers(list){ let s=0; for(const p of (list||[])){ s += getTicketCountForPlayer(p); } return s; }
function packTicketsForDB(list){
  // list: [{ticket, color}] -> {ticket, ticket_color} de insert DB
  if(!list || list.length===0){ const t=generateLotoTicket(); return {ticket:t, ticket_color:'#00d2ff'}; }
  if(list.length===1) return {ticket:list[0].ticket, ticket_color:list[0].color||'#00d2ff'};
  return {ticket: list.map(x=>x.ticket), ticket_color: list.map(x=>x.color||'#00d2ff')};
}
function extractTicketsFromClient(obj){
  // obj co the la req.body, socket payload {tickets, ticket, ticketColor, ticketColors}
  if(!obj) return null;
  try{
    if(Array.isArray(obj.tickets) && obj.tickets.length>0){
      const out=[];
      for(const e of obj.tickets){
        if(!e) continue;
        const t = (e && e.ticket) ? e.ticket : e;
        const col = (e && (e.color||e.ticketColor||e.ticket_color)) ? (e.color||e.ticketColor||e.ticket_color) : (obj.ticketColor||obj.ticket_color||'#00d2ff');
        if(isValidLotoTicket(t)) out.push({ticket:t, color:col});
      }
      if(out.length>0) return out;
      // tickets gui len nhung ve loi -> tra [] de caller bao loi, khong tu sinh ve khac
      return [];
    }
    if(obj.ticket){
      if(isValidLotoTicket(obj.ticket)) return [{ticket: obj.ticket, color: obj.ticketColor||obj.ticket_color||'#00d2ff'}];
      return [];
    }
  }catch(e){}
  return null; // khong gui ve -> caller tu sinh
}
function flattenTakenTickets(players){
  const out=[];
  for(const p of (players||[])){
    for(const t of normalizePlayerTickets(p)) out.push(t.ticket);
  }
  return out;
}
// ===== FISHER-YATES: xao 1-90 that ngau nhien, thay cho sort(()=>Math.random()-0.5) bi lech =====
// sort() voi comparator ngau nhien khong tao hoan vi deu: so nho co xu huong ra som hon so lon.
// Fisher-Yates + crypto.randomInt cho moi hoan vi 1-90 co xac suat nhu nhau.
function shuffleNumbers90(){
  const arr = Array.from({length:90},(_,i)=>i+1);
  for(let i=arr.length-1;i>0;i--){
    const j = crypto.randomInt(i+1);
    const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
  }
  return arr;
}
function checkWin(ticket, drawnSet){
  if(!ticket || !drawnSet) return false;
  for(let r=0;r<3;r++){
    const row = ticket[r];
    if(!row) continue;
    const rowNums = row.filter(v=> v!==null && v!==undefined);
    // FIX: phải đủ 5 số mới tính thắng, tránh vé lỗi báo ảo
    if(rowNums.length !== 5) continue;
    if(rowNums.every(n=>drawnSet.has(n))) return true;
  }
  return false;
}
function getWinningRowInfo(ticket, drawnSet){
  if(!ticket || !drawnSet) return null;
  for(let r=0;r<3;r++){
    const row = ticket[r];
    if(!row) continue;
    const rowNums = row.filter(v=> v!==null && v!==undefined);
    if(rowNums.length !== 5) continue;
    if(rowNums.every(n=>drawnSet.has(n))){
      return { row: r, numbers: rowNums };
    }
  }
  return null;
}

function getAudioVariantForNumber(num, drawIndex, roomId){
  const maxVariants = 3;
  let roomHash = 0;
  if(roomId){
    for(let i=0;i<roomId.length;i++) roomHash += roomId.charCodeAt(i);
  }
  const variant = (num * 7 + drawIndex * 13 + roomHash) % maxVariants;
  return variant;
}

// ===== API: Auth + OTP =====
async function handleOtpSend(req,res){
  const emailRaw = (req.body && req.body.email) || req.query.email;
  if(!emailRaw) return res.status(400).json({ok:false, message:"Thiếu email"});
  const email = emailRaw.toLowerCase().trim();
  try{
    const {data: profile} = await supabase.from('profiles').select('id,email').eq('email', email).maybeSingle();
    let userExists = !!profile;
    if(!userExists){
      try{
        const {data: {users}, error} = await supabase.auth.admin.listUsers();
        if(!error && users){
          userExists = users.some(u => u.email && u.email.toLowerCase() === email);
        }
      }catch(e){ console.log("listUsers error", e.message); }
    }
    if(!userExists){
      return res.status(404).json({ok:false, message:"Email không tồn tại!"});
    }
  }catch(checkErr){
    console.log("Check email exists error:", checkErr.message);
  }
  const otp = Math.floor(100000+Math.random()*900000).toString();
  try{ await supabase.from('password_otps').insert({email, otp}); }catch(e){}
  try{
    const url = `${APPSCRIPT_URL}?action=sendOTP&email=${encodeURIComponent(email)}&otp=${otp}&type=forgot&ip=${encodeURIComponent(req.ip||'')}`;
    const resp = await fetch(url);
    const text = await resp.text();
    let json; try{ json = JSON.parse(text); }catch{}
    if(json && json.success === false){
      return res.status(500).json({ok:false, message: json.message || text});
    }
    if(text.includes("❌")){
      return res.status(500).json({ok:false, message:text});
    }
    res.json({ok:true, message:"Đã gửi OTP tới " + email, otp_debug: otp});
  }catch(e){ res.status(500).json({ok:false, error:e.message}); }
}
app.post('/api/otp/send', handleOtpSend);
app.get('/api/otp/send', handleOtpSend);

app.post('/api/auth/confirm-all', async (req,res)=>{
  try{
    const {data:{users}, error} = await supabase.auth.admin.listUsers();
    if(error) return res.status(500).json({ok:false, error:error.message});
    let fixed = 0;
    for(const u of users){
      if(!u.email_confirmed_at){
        await supabase.auth.admin.updateUserById(u.id, {email_confirm:true});
        fixed++;
      }
    }
    res.json({ok:true, message:`Da xac nhan ${fixed} user`, fixed});
  }catch(e){ res.status(500).json({ok:false, error:e.message}); }
});
app.get('/api/auth/confirm-all', async (req,res)=>{
  try{
    const {data:{users}, error} = await supabase.auth.admin.listUsers();
    if(error) return res.status(500).json({ok:false, error:error.message});
    let fixed = 0;
    for(const u of users){
      if(!u.email_confirmed_at){
        await supabase.auth.admin.updateUserById(u.id, {email_confirm:true});
        fixed++;
      }
    }
    res.json({ok:true, message:`Da xac nhan ${fixed} user`, fixed});
  }catch(e){ res.status(500).json({ok:false, error:e.message}); }
});

// ===== NEW: Profile APIs =====
app.get('/api/profile/:userId', async (req,res)=>{
  try{
    const {userId} = req.params;
    console.log('[API /api/profile/:userId] request for', userId);
    const profile = await getProfileById(userId);
    if(!profile){
      console.log('[API /api/profile/:userId] FAILED for', userId);
      return res.status(404).json({error:'Profile not found - auto-create failed, check logs', userId});
    }
    console.log('[API /api/profile/:userId] SUCCESS', profile.id);
    const demo_balance = profile.demo_balance !== undefined ? profile.demo_balance : 100000;
    const balance = profile.balance || 0;
    const total_deposited = profile.total_deposited || 0;
    const total_wagered = profile.total_wagered || 0;
    const role = profile.role || 'user';
    res.json({...profile, demo_balance, balance, total_deposited, total_wagered, role, total_balance: balance + demo_balance});
  }catch(e){ 
    console.log('[API /api/profile/:userId] exception', e.message);
    res.status(500).json({error:e.message}); 
  }
});

app.post('/api/profile/bank', async (req,res)=>{
  try{
    const {userId, bank_name, bank_account, account_holder} = req.body;
    if(!userId) return res.status(400).json({error:'Missing userId'});
    if(!bank_name || !bank_account || !account_holder) return res.status(400).json({error:'Thiếu thông tin ngân hàng'});
    const {data, error} = await supabase.from('profiles').update({bank_name, bank_account, account_holder, bank_updated_at: new Date().toISOString()}).eq('id', userId).select().single();
    if(error) return res.status(500).json({error:error.message});
    res.json({ok:true, profile:data});
  }catch(e){ res.status(500).json({error:e.message}); }
});

app.post('/api/profile/change-password', async (req,res)=>{
  try{
    const {userId, newPassword} = req.body;
    if(!userId || !newPassword) return res.status(400).json({error:'Missing params'});
    if(newPassword.length < 6) return res.status(400).json({error:'Mật khẩu phải >=6 ký tự'});
    const {error} = await supabase.auth.admin.updateUserById(userId, {password: newPassword});
    if(error) return res.status(500).json({error:error.message});
    res.json({ok:true, message:'Đổi mật khẩu thành công'});
  }catch(e){ res.status(500).json({error:e.message}); }
});
// ===== DOI TEN HIEN THI (khong doi email, khong can xac thuc lai) =====
app.post('/api/profile/change-username', async (req,res)=>{
  try{
    const {userId, username} = req.body;
    if(!userId || !username) return res.status(400).json({error:'Missing params'});
    const clean = String(username).trim();
    if(clean.length < 2) return res.status(400).json({error:'Tên hiển thị quá ngắn (tối thiểu 2 ký tự)'});
    if(clean.length > 20) return res.status(400).json({error:'Tên hiển thị tối đa 20 ký tự'});
    if(!/^[a-zA-Z0-9_\u00C0-\u1EF9 ]+$/.test(clean)) return res.status(400).json({error:'Tên chỉ được chứa chữ, số, dấu gạch dưới và khoảng trắng'});
    const {data: existing, error: checkErr} = await supabase.from('profiles').select('id').eq('username', clean).neq('id', userId).maybeSingle();
    if(checkErr) return res.status(500).json({error:checkErr.message});
    if(existing) return res.status(409).json({error:'Tên này đã có người dùng, chọn tên khác'});
    const {data, error} = await supabase.from('profiles').update({username: clean}).eq('id', userId).select('id, username').single();
    if(error) return res.status(500).json({error:error.message});
    res.json({ok:true, message:'Đổi tên thành công', username: data.username});
  }catch(e){ res.status(500).json({error:e.message}); }
});

app.get('/api/user/profile', async (req,res)=>{
  const userId = req.query.userId;
  if(!userId) return res.status(400).json({error:'Missing userId'});
  try{
    console.log('[API /api/user/profile] request for', userId);
    const profile = await getProfileById(userId);
    if(!profile){
      console.log('[API /api/user/profile] FAILED to get/create profile for', userId);
      return res.status(404).json({
        error:'Profile not found and auto-create failed - check server logs for [getProfileById]',
        userId,
        hint: '1) Check Render logs for SELECT/INSERT errors, 2) Check if table has extra NOT NULL columns, 3) Run SQL to create profile manually',
        supabaseUrl: process.env.SUPABASE_URL ? 'set' : 'NOT SET',
        serviceKey: process.env.SUPABASE_SERVICE_KEY ? 'set' : 'NOT SET'
      });
    }
    console.log('[API /api/user/profile] SUCCESS', profile.id, profile.username, 'balance', profile.balance);
    res.json({ok:true, profile, balance: profile.balance, demo_balance: profile.demo_balance, ...profile});
  }catch(e){
    console.log('[API /api/user/profile] exception', e.message);
    res.status(500).json({error:e.message, userId});
  }
});

// ===== PHI RUT TIEN: 6% - rut X thi phi = floor(X*6%), thuc nhan = X - phi. So du tru = X (goc), admin chuyen khoan = thuc nhan. =====
const WITHDRAW_FEE_PERCENT = 6;
function calcWithdrawFee(amount){ const a = Math.max(0, Math.floor(Number(amount)||0)); const fee = Math.floor(a * WITHDRAW_FEE_PERCENT / 100); return {fee, net: a - fee, feePercent: WITHDRAW_FEE_PERCENT}; }
function withWithdrawFee(w){ if(!w) return w; const c = calcWithdrawFee(w.amount); return {...w, fee: (w.fee!=null? w.fee: c.fee), feePercent: WITHDRAW_FEE_PERCENT, netAmount: (w.net_amount!=null? w.net_amount: c.net), net_amount: (w.net_amount!=null? w.net_amount: c.net)}; }
// ===== NEW: Withdrawal APIs =====
app.post('/api/withdrawals/request', async (req,res)=>{
  try{
    const {userId, amount, bank_name, bank_account, account_holder} = req.body;
    if(!userId || !amount) return res.status(400).json({error:'Thiếu thông tin'});
    const amt = parseInt(amount);
    if(amt < 50000) return res.status(400).json({error:'Số tiền rút tối thiểu 50,000 xu'});
    
    const profile = await getProfileById(userId);
    if(!profile) return res.status(404).json({error:'User not found'});
    if(profile.is_banned) return res.status(403).json({error:'Tài khoản bị khóa, không thể rút tiền'});

    // CHAN TAO LENH MOI khi dang co 1 lenh rut cho duyet (server chan that - client co the bi goi API truc tiep)
    const {data: existingPending} = await supabase.from('withdrawals').select('id, amount, created_at').eq('user_id', userId).eq('status', 'pending').limit(1);
    if(existingPending && existingPending.length > 0){
      return res.status(400).json({error:`Bạn đang có 1 lệnh rút tiền đang chờ duyệt (${Number(existingPending[0].amount).toLocaleString()} xu). Vui lòng chờ admin xử lý xong rồi mới tạo lệnh mới.`});
    }
    
    const realBalance = profile.balance || 0;
    const totalDeposited = profile.total_deposited || 0;
    const totalWagered = profile.total_wagered || 0;
    
    if(realBalance < amt) return res.status(400).json({error:`Số dư thật không đủ. Bạn có ${realBalance.toLocaleString()} xu thật`});
    
    // Wager requirement: must wager at least total_deposited
    if(totalDeposited > 0 && totalWagered < totalDeposited){
      const need = totalDeposited - totalWagered;
      return res.status(400).json({error:`Bạn cần cược thêm ${need.toLocaleString()} xu nữa mới được rút. Đã cược ${totalWagered.toLocaleString()}/${totalDeposited.toLocaleString()}`, need, totalWagered, totalDeposited});
    }
    
    // Use provided bank or profile bank
    const finalBankName = bank_name || profile.bank_name;
    const finalBankAccount = bank_account || profile.bank_account;
    const finalAccountHolder = account_holder || profile.account_holder;
    
    if(!finalBankName || !finalBankAccount || !finalAccountHolder){
      return res.status(400).json({error:'Vui lòng cập nhật thông tin ngân hàng trước khi rút'});
    }
    
    // PHI RUT 6%: rut amt thi phi = floor(amt*6%), thuc nhan = amt - phi. Luu fee/net neu DB co cot, neu khong co cot thi van chay (fallback khong co fee cols).
    const _wf = calcWithdrawFee(amt);
    let _wdData = null, _wdErr = null;
    try{
      const _r = await supabase.from('withdrawals').insert({ user_id: userId, amount: amt, fee: _wf.fee, fee_percent: WITHDRAW_FEE_PERCENT, net_amount: _wf.net, bank_name: finalBankName, bank_account: finalBankAccount, account_holder: finalAccountHolder, status: 'pending' }).select().single();
      _wdData = _r.data; _wdErr = _r.error;
      if(_wdErr && /column|fee|net/i.test(_wdErr.message||'')){
        const _r2 = await supabase.from('withdrawals').insert({ user_id: userId, amount: amt, bank_name: finalBankName, bank_account: finalBankAccount, account_holder: finalAccountHolder, status: 'pending' }).select().single();
        _wdData = _r2.data; _wdErr = _r2.error;
      }
    }catch(e){ _wdErr = e; }
    const data = _wdData, error = _wdErr;
    if(error) return res.status(500).json({error:error.message});
    
    // Bao Telegram: yeu cau rut tien
    // NGUYEN NHAN MAT TIN CU: notifyTelegram() fire-and-forget, khong tra ket qua,
    // khong log khi thanh cong. Neu Telegram loi (bot bi kick khoi group, chat_id cu
    // sau khi group migrate sang supergroup, token sai, parse HTML loi) thi tin mat lang.
    // FIX: gui xong moi danh dau da bao. Neu gui lan 1 fail -> KHONG danh dau, de
    // watcher ben duoi (30s) tu gui lai. Neu gui ok -> danh dau de watcher khong gui trung.
    const withdrawMsg = '💸 <b>YÊU CẦU RÚT TIỀN</b>\n👤 Tên: ' + escapeHtml(profile.username || '—') + '\n📧 Email: ' + escapeHtml(profile.email || '—') + '\n💵 Số tiền: ' + Number(amt).toLocaleString() + ' xu (phi 6% = ' + Number(_wf.fee).toLocaleString() + ' - thuc nhan ' + Number(_wf.net).toLocaleString() + ')' + '\n🏦 Ngân hàng: ' + escapeHtml(finalBankName) + ' - STK: ' + escapeHtml(finalBankAccount) + ' (Chủ TK: ' + escapeHtml(finalAccountHolder) + ')' + '\n🌐 IP: ' + escapeHtml(getClientIp(req)) + '\n🕐 Thời gian: ' + formatVnTime(new Date()) + '\n🔗 Domain: ' + escapeHtml(getDomain(req));
    console.log('[WITHDRAW] Da tao lenh rut id=' + data.id + ' user=' + (profile.username || userId) + ' amount=' + amt + ' -> dang gui Telegram...');
    sendTelegram(withdrawMsg).then((ok)=>{
      if(ok){ notifiedWithdrawals.add(data.id); }
      else{ console.log('[WITHDRAW] Telegram lan 1 fail, watcher se gui lai sau 30s id=' + data.id); }
    }).catch(()=>{});
    res.json({ok:true, withdrawal:withWithdrawFee(data), fee: _wf.fee, netAmount: _wf.net, feePercent: WITHDRAW_FEE_PERCENT, message:`Đã tạo lệnh rút tiền ${amt.toLocaleString()} xu (phí 6% = ${_wf.fee.toLocaleString()}, thực nhận ${_wf.net.toLocaleString()}), vui lòng chờ admin duyệt`});
  }catch(e){ res.status(500).json({error:e.message}); }
});

// ===== WATCHER: Bao Telegram cho lenh rut tao TRUC TIEP qua Supabase (bypass backend) =====
// NGUYEN NHAN CHINH KHIEN MAT TIN: neu frontend/theme insert truc tiep vao bang
// withdrawals (supabase.from('withdrawals').insert(...)) thay vi goi
// POST /api/withdrawals/request thi ham notifyTelegram o tren KHONG BAO GIO duoc goi,
// du lenh rut van hien trong admin. Watcher nay quet moi 30s cac lenh pending
// chua duoc bao -> gui Telegram, nen du lenh tao bang duong nao cung co tin.
// Dong thoi no cung la co che retry khi gui lan 1 o API bi fail (Telegram loi tam thoi).
async function watchNewWithdrawals(){
  try{
    const {data: pendings, error} = await supabase.from('withdrawals').select('id, user_id, amount, bank_name, bank_account, account_holder, created_at').eq('status','pending').order('created_at',{ascending:false}).limit(50);
    if(error || !pendings) return;
    for(const wd of pendings){
      if(notifiedWithdrawals.has(wd.id)) continue;
      // Bo qua lenh qua cu (>24h) de khong spam khi Telegram chet lau / restart
      if(wd.created_at && (Date.now() - new Date(wd.created_at).getTime() > 24*3600*1000)){ notifiedWithdrawals.add(wd.id); continue; }
      let prof = null;
      try{ prof = await getProfileById(wd.user_id); }catch(e){}
      const msg = '💸 <b>YÊU CẦU RÚT TIỀN</b>\n👤 Tên: ' + escapeHtml((prof && prof.username) || '—') + '\n📧 Email: ' + escapeHtml((prof && prof.email) || '—') + '\n💵 Số tiền: ' + Number(wd.amount || 0).toLocaleString() + ' xu (phi 6% = ' + Number(calcWithdrawFee(wd.amount||0).fee).toLocaleString() + ' - thuc nhan ' + Number(calcWithdrawFee(wd.amount||0).net).toLocaleString() + ')' + '\n🏦 Ngân hàng: ' + escapeHtml(wd.bank_name || '—') + ' - STK: ' + escapeHtml(wd.bank_account || '—') + ' (Chủ TK: ' + escapeHtml(wd.account_holder || '—') + ')' + '\n🕐 Thời gian: ' + formatVnTime(wd.created_at ? new Date(wd.created_at) : new Date());
      console.log('[WITHDRAW-WATCHER] Phat hien lenh rut chua bao Telegram id=' + wd.id + ' -> dang gui...');
      const ok = await sendTelegram(msg);
      if(ok){ notifiedWithdrawals.add(wd.id); }
      else{ console.log('[WITHDRAW-WATCHER] Telegram fail, se thu lai sau 30s id=' + wd.id); }
    }
  }catch(e){ console.log('[WITHDRAW-WATCHER] error', e.message); }
}
setInterval(watchNewWithdrawals, 30*1000);
setTimeout(async ()=>{
  // Khi restart: chi danh dau nhung lenh pending CU >10 phut (da co co hoi duoc bao truoc khi restart).
  // Lenh moi <10 phut de watcher gui, tranh truong hop lenh vua tao chua kip bao thi server restart -> mat tin.
  try{
    const {data} = await supabase.from('withdrawals').select('id, created_at').eq('status','pending');
    (data || []).forEach((w)=>{ if(w.created_at && (Date.now() - new Date(w.created_at).getTime() > 10*60*1000)) notifiedWithdrawals.add(w.id); });
  }catch(e){}
  watchNewWithdrawals();
}, 10000);

// API test Telegram: admin goi de kiem tra ngay token / chat_id co song khong
// POST /api/test-telegram {adminId} -> tra {ok, telegramOk} + log [TELEGRAM] tren Render
app.post('/api/test-telegram', async (req,res)=>{
  try{
    const {adminId} = req.body || {};
    const adminProfile = await getProfileById(adminId);
    if(!isAdmin(adminProfile)) return res.status(403).json({ok:false, error:'Forbidden'});
    const ok = await sendTelegram('🔔 <b>TEST TELEGRAM</b>\nBot + chat_id van hoat dong. Thoi gian: ' + formatVnTime(new Date()));
    res.json({ok:true, telegramOk: ok, chatId: TELEGRAM_CHAT_ID});
  }catch(e){ res.status(500).json({ok:false, error:e.message}); }
});

app.get('/api/withdrawals/my/:userId', async (req,res)=>{
  try{
    const {userId} = req.params;
    const {data, error} = await supabase.from('withdrawals').select('*').eq('user_id', userId).order('created_at', {ascending:false});
    if(error) return res.status(500).json({error:error.message});
    res.json((data||[]).map(withWithdrawFee));
  }catch(e){ res.status(500).json({error:e.message}); }
});

app.get('/api/withdrawals/all', async (req,res)=>{
  try{
    const {userId} = req.query;
    if(!userId) return res.status(400).json({error:'Missing userId'});
    const profile = await getProfileById(userId);
    if(!profile || profile.role !== 'admin') return res.status(403).json({error:'Không có quyền admin'});
    
    const {data, error} = await supabase.from('withdrawals').select('*, profiles!withdrawals_user_id_fkey(username, email)').order('created_at', {ascending:false});
    if(error) return res.status(500).json({error:error.message});
    res.json(data || []);
  }catch(e){ res.status(500).json({error:e.message}); }
});

// ===== NEW: Admin APIs =====
function isAdmin(profile){
  return profile && profile.role === 'admin';
}

app.get('/api/admin/users', async (req,res)=>{
  try{
    const {adminId} = req.query;
    const adminProfile = await getProfileById(adminId);
    if(!isAdmin(adminProfile)) return res.status(403).json({error:'Forbidden'});
    
    const {data, error} = await supabase.from('profiles').select('*').order('created_at', {ascending:false}).limit(100);
    if(error) return res.status(500).json({error:error.message});
    res.json(data || []);
  }catch(e){ res.status(500).json({error:e.message}); }
});

app.get('/api/admin/withdrawals', async (req,res)=>{
  try{
    const {adminId, status} = req.query;
    const adminProfile = await getProfileById(adminId);
    if(!isAdmin(adminProfile)) return res.status(403).json({error:'Forbidden'});
    
    let query = supabase.from('withdrawals').select('*, profiles!withdrawals_user_id_fkey(username, email, balance, demo_balance)').order('created_at', {ascending:false});
    if(status) query = query.eq('status', status);
    const {data, error} = await query;
    if(error) return res.status(500).json({error:error.message});
    res.json((data||[]).map(withWithdrawFee));
  }catch(e){ res.status(500).json({error:e.message}); }
});

// Lay 1 lenh rut kem SO DU THUC TE hien tai cua user (admin mo modal Xu ly -> kiem tra ngay, truoc khi quet QR chuyen khoan)
app.get('/api/admin/withdrawals/:id', async (req,res)=>{
  try{
    const {adminId} = req.query;
    const adminProfile = await getProfileById(adminId);
    if(!isAdmin(adminProfile)) return res.status(403).json({error:'Forbidden'});
    const {id} = req.params;
    const {data: wd, error} = await supabase.from('withdrawals').select('*, profiles!withdrawals_user_id_fkey(username, email, balance, demo_balance)').eq('id', id).single();
    if(error || !wd) return res.status(404).json({error:'Withdrawal not found'});
    res.json(withWithdrawFee(wd));
  }catch(e){ res.status(500).json({error:e.message}); }
});

app.post('/api/admin/withdrawals/:id/approve', async (req,res)=>{
  try{
    const {id} = req.params;
    const {adminId, note} = req.body;
    const adminProfile = await getProfileById(adminId);
    if(!isAdmin(adminProfile)) return res.status(403).json({error:'Forbidden'});
    
    const {data: wd} = await supabase.from('withdrawals').select('*, profiles!withdrawals_user_id_fkey(balance)').eq('id', id).single();
    if(!wd) return res.status(404).json({error:'Withdrawal not found'});
    if(wd.status !== 'pending') return res.status(400).json({error:'Lệnh đã được xử lý'});
    
    const profile = await getProfileById(wd.user_id);
    if(!profile) return res.status(404).json({error:'User not found'});
    // KIEM TRA LAI SO DU THUC TE ngay luc admin bam Duyet (user co the da choi thua het sau khi tao lenh)
    if((profile.balance || 0) < wd.amount) return res.status(400).json({error:'INSUFFICIENT_BALANCE', message:`User ${profile.username || ''} chỉ còn ${(profile.balance || 0).toLocaleString()} xu thật, không đủ cho lệnh rút ${wd.amount.toLocaleString()} xu.`, currentBalance: profile.balance || 0, needed: wd.amount, shortfall: wd.amount - (profile.balance || 0), username: profile.username || '', email: profile.email || ''});
    
    // PHI RUT 6%: tru du = so rut goc (wd.amount), admin chuyen khoan = thuc nhan (net). Phi la phan admin giu lai.
    const _wfAp = calcWithdrawFee(wd.amount);
    const newBalance = (profile.balance || 0) - wd.amount;
    const newTotalWithdrawn = (profile.total_withdrawn || 0) + wd.amount;
    await supabase.from('profiles').update({balance: newBalance, total_withdrawn: newTotalWithdrawn}).eq('id', wd.user_id);
    
    // Update withdrawal
    const {data, error} = await supabase.from('withdrawals').update({status:'approved', processed_at: new Date().toISOString(), admin_id: adminId, admin_note: note || 'Đã duyệt'}).eq('id', id).select().single();
    if(error) return res.status(500).json({error:error.message});
    
    await supabase.from('transactions').insert([{user_id: wd.user_id, type:'withdraw', amount: -wd.amount, description: `Rút tiền ${wd.amount} về ${wd.bank_name} ${wd.bank_account} (phí 6% = ${_wfAp.fee}, thực nhận ${_wfAp.net})`}]);
    res.json({ok:true, withdrawal:withWithdrawFee(data), fee: _wfAp.fee, netAmount: _wfAp.net, feePercent: WITHDRAW_FEE_PERCENT});
  }catch(e){ res.status(500).json({error:e.message}); }
});

app.post('/api/admin/withdrawals/:id/reject', async (req,res)=>{
  try{
    const {id} = req.params;
    const {adminId, note} = req.body;
    const adminProfile = await getProfileById(adminId);
    if(!isAdmin(adminProfile)) return res.status(403).json({error:'Forbidden'});
    
    const {data, error} = await supabase.from('withdrawals').update({status:'rejected', processed_at: new Date().toISOString(), admin_id: adminId, admin_note: note || 'Bị từ chối'}).eq('id', id).select().single();
    if(error) return res.status(500).json({error:error.message});
    res.json({ok:true, withdrawal:data});
  }catch(e){ res.status(500).json({error:e.message}); }
});

app.post('/api/admin/users/:id/ban', async (req,res)=>{
  try{
    const {id} = req.params;
    const {adminId, reason} = req.body;
    const adminProfile = await getProfileById(adminId);
    if(!isAdmin(adminProfile)) return res.status(403).json({error:'Forbidden'});
    
    const {data, error} = await supabase.from('profiles').update({is_banned:true, banned_reason: reason || 'Vi phạm', banned_at: new Date().toISOString(), banned_by: adminId}).eq('id', id).select().single();
    if(error) return res.status(500).json({error:error.message});
    res.json({ok:true, user:data});
  }catch(e){ res.status(500).json({error:e.message}); }
});

app.post('/api/admin/users/:id/unban', async (req,res)=>{
  try{
    const {id} = req.params;
    const {adminId} = req.body;
    const adminProfile = await getProfileById(adminId);
    if(!isAdmin(adminProfile)) return res.status(403).json({error:'Forbidden'});
    
    const {data, error} = await supabase.from('profiles').update({is_banned:false, banned_reason:null, banned_at:null}).eq('id', id).select().single();
    if(error) return res.status(500).json({error:error.message});
    res.json({ok:true, user:data});
  }catch(e){ res.status(500).json({error:e.message}); }
});

app.get('/api/admin/stats', async (req,res)=>{
  try{
    const {adminId} = req.query;
    const adminProfile = await getProfileById(adminId);
    if(!isAdmin(adminProfile)) return res.status(403).json({error:'Forbidden'});

    // ---- Chuan hoa 1 row (view hay fallback) ve 1 shape duy nhat de client khong phai doan ten cot ----
    const num = (v)=>{ const n = Number(v); return Number.isFinite(n) ? n : 0; };
    const pickName = (row)=>{
      if(!row) return '';
      if(row.username) return row.username;
      const prof = row.profiles;
      if(Array.isArray(prof) && prof[0]) return prof[0].username || prof[0].email || '';
      if(prof && typeof prof === 'object') return prof.username || prof.email || '';
      if(row.email) return row.email;
      return '';
    };
    const normWinner = (row)=>{
      const username = pickName(row);
      return {
        user_id: row.user_id || row.userId || null,
        username,
        profiles: { username: username || (row.user_id ? String(row.user_id).slice(0,8) : 'N/A') },
        amount: num(row.total_win ?? row.total_amount ?? row.total_won ?? row.amount ?? row.sum),
        total_win: num(row.total_win ?? row.total_amount ?? row.total_won ?? row.amount ?? row.sum),
        count: num(row.win_count ?? row.count ?? row.total_wins ?? row.wins ?? 0),
        win_count: num(row.win_count ?? row.count ?? row.total_wins ?? row.wins ?? 0),
        total_win_demo: num(row.total_win_demo ?? row.demo_amount ?? 0),
        win_demo_count: num(row.win_demo_count ?? row.demo_count ?? 0),
      };
    };
    const normLoser = (row)=>{
      const username = pickName(row);
      return {
        user_id: row.user_id || row.userId || null,
        username,
        profiles: { username: username || (row.user_id ? String(row.user_id).slice(0,8) : 'N/A') },
        amount: num(row.total_lose ?? row.total_amount ?? row.total_lost ?? row.amount ?? row.sum),
        total_lose: num(row.total_lose ?? row.total_amount ?? row.total_lost ?? row.amount ?? row.sum),
        count: num(row.lose_count ?? row.count ?? row.total_loses ?? row.loses ?? 0),
        lose_count: num(row.lose_count ?? row.count ?? row.total_loses ?? row.loses ?? 0),
        total_lose_demo: num(row.total_lose_demo ?? row.demo_amount ?? 0),
        lose_demo_count: num(row.lose_demo_count ?? row.demo_count ?? 0),
      };
    };
    // View tra ve toan 0 (sai ten cot) thi coi nhu view hong -> dung fallback ben duoi.
    const viewLooksBroken = (rows, amountKey, countKey)=> rows.every(r=>num(r[amountKey])===0 && num(r[countKey])===0 && num(r.total_win_demo ?? r.total_lose_demo ?? 0)===0);

    // ---- Doc het transactions theo trang (Supabase mac dinh cap 1000 rows) ----
    async function fetchAllTxByTypes(types){
      const out = [];
      const PAGE = 1000;
      for(let from=0; from<50000; from+=PAGE){
        const {data, error} = await supabase.from('transactions').select('user_id, amount, type').in('type', types).range(from, from+PAGE-1);
        if(error) throw new Error(error.message);
        if(!data || !data.length) break;
        out.push(...data);
        if(data.length < PAGE) break;
      }
      return out;
    }
    async function attachUsernames(rows){
      for(const r of rows){
        if(!r.username){
          const prof = await getProfileById(r.user_id);
          r.username = prof ? (prof.username || prof.email || '') : '';
          r.profiles = { username: r.username || (r.user_id ? String(r.user_id).slice(0,8) : 'N/A') };
        }
      }
      return rows;
    }

    let winStats = null;
    let loseStats = null;
    // 1) Thu view truoc (neu Supabase co tao view) - NHUNG van chuan hoa lai ten cot.
    try{
      const {data: winnersView, error: wErr} = await supabase.from('admin_top_winners').select('*').limit(20);
      if(!wErr && winnersView && winnersView.length>0){
        const mapped = winnersView.map(normWinner);
        if(!viewLooksBroken(mapped, 'total_win', 'win_count')) winStats = mapped;
      }
    }catch(e){ console.log('admin_top_winners view error', e.message); }
    try{
      const {data: losersView, error: lErr} = await supabase.from('admin_top_losers').select('*').limit(20);
      if(!lErr && losersView && losersView.length>0){
        const mapped = losersView.map(normLoser);
        if(!viewLooksBroken(mapped, 'total_lose', 'lose_count')) loseStats = mapped;
      }
    }catch(e){ console.log('admin_top_losers view error', e.message); }

    // 2) Fallback: tong hop tu transactions - gom ca that + demo (RIENG BIET),
    // gom ca forfeit (roi phong khi dang quay mat cuoc cung la thua, truoc day bi sot).
    if(!winStats){
      const rows = await fetchAllTxByTypes(['win','win_demo']);
      const grouped = {};
      rows.forEach(t=>{
        if(!grouped[t.user_id]) grouped[t.user_id]={user_id:t.user_id, total_win:0, win_count:0, total_win_demo:0, win_demo_count:0};
        if(t.type==='win'){ grouped[t.user_id].total_win += num(t.amount); grouped[t.user_id].win_count++; }
        else { grouped[t.user_id].total_win_demo += num(t.amount); grouped[t.user_id].win_demo_count++; }
      });
      winStats = Object.values(grouped).sort((a,b)=>(b.total_win-a.total_win) || (b.total_win_demo-a.total_win_demo)).slice(0,20).map(r=>({...r, amount:r.total_win, count:r.win_count, username:''}));
      await attachUsernames(winStats);
    }
    if(!loseStats){
      const rows = await fetchAllTxByTypes(['lose','lose_demo','forfeit','forfeit_demo']);
      const grouped = {};
      rows.forEach(t=>{
        if(!grouped[t.user_id]) grouped[t.user_id]={user_id:t.user_id, total_lose:0, lose_count:0, total_lose_demo:0, lose_demo_count:0};
        if(t.type==='lose' || t.type==='forfeit'){ grouped[t.user_id].total_lose += Math.abs(num(t.amount)); grouped[t.user_id].lose_count++; }
        else { grouped[t.user_id].total_lose_demo += Math.abs(num(t.amount)); grouped[t.user_id].lose_demo_count++; }
      });
      loseStats = Object.values(grouped).sort((a,b)=>(b.total_lose-a.total_lose) || (b.total_lose_demo-a.total_lose_demo)).slice(0,20).map(r=>({...r, amount:r.total_lose, count:r.lose_count, username:''}));
      await attachUsernames(loseStats);
    }

    let withdrawStats = [];
    try{
      const {data} = await supabase.from('withdrawals').select('user_id, amount, profiles!withdrawals_user_id_fkey(username)').eq('status','approved').order('amount', {ascending:false}).limit(20);
      withdrawStats = data || [];
    }catch(e){
      const {data} = await supabase.from('withdrawals').select('user_id, amount').eq('status','approved');
      if(data){
        const grouped = {};
        data.forEach(t=>{
          if(!grouped[t.user_id]) grouped[t.user_id]={user_id:t.user_id, amount:0};
          grouped[t.user_id].amount += t.amount;
        });
        withdrawStats = Object.values(grouped).sort((a,b)=>b.amount-a.amount).slice(0,20);
        for(let w of withdrawStats){
          const prof = await getProfileById(w.user_id);
          w.profiles = {username: prof ? (prof.username||prof.email) : w.user_id.slice(0,8)};
        }
      }
    }

    res.json({topWinners: winStats || [], topLosers: loseStats || [], topWithdrawals: withdrawStats || []});
  }catch(e){ console.log('stats error', e); res.status(500).json({error:e.message}); }
});


app.get('/api/admin/transactions/:userId', async (req,res)=>{
  try{
    const {userId} = req.params;
    const {adminId} = req.query;
    const adminProfile = await getProfileById(adminId);
    if(!isAdmin(adminProfile)) return res.status(403).json({error:'Forbidden'});
    
    const {data, error} = await supabase.from('transactions').select('*').eq('user_id', userId).order('created_at', {ascending:false}).limit(50);
    if(error) return res.status(500).json({error:error.message});
    res.json(data || []);
  }catch(e){ res.status(500).json({error:e.message}); }
});

function generateTransferContent(userId){
  // NAP + 4 ky tu cuoi userId + 4 ky tu random
  const shortId = userId ? userId.toString().slice(-4).toUpperCase() : 'XXXX';
  const random = nanoid(4).toUpperCase();
  return `NAP${shortId}${random}`;
}

// API: Tao lenh nap tien
app.post('/api/deposit/create', async (req, res) => {
  try{
    const { userId, amount } = req.body;
    if(!userId) return res.status(400).json({error: 'Thieu userId'});
    const amt = parseInt(amount);
    if(!amt || amt < 10000) return res.status(400).json({error: 'So tien toi thieu 10,000 VND'});
    if(amt > 50000000) return res.status(400).json({error: 'So tien toi da 50,000,000 VND'});

    const transferContent = generateTransferContent(userId);
    const depositId = 'DEP-' + nanoid(8).toUpperCase();
    
    // Luu vao DB - bang deposits
    const { data, error } = await supabase.from('deposits').insert({
      id: depositId,
      user_id: userId,
      amount: amt,
      transfer_content: transferContent,
      transfer_content_lower: transferContent.toLowerCase(),
      status: 'pending',
      bank: DEPOSIT_BANK_INFO.bank,
      account_number: DEPOSIT_BANK_INFO.account,
      account_holder: DEPOSIT_BANK_INFO.holder
    }).select().single();

    if(error){
      console.log('Deposit create error:', error.message);
      // Neu bang chua ton tai, thu tao bang tam thoi bang cach return truc tiep
      // Van tra ve thong tin de frontend hien thi
      // Bao Telegram ca khi insert DB that bai (nguoi dung van nhan duoc thong tin chuyen khoan)
      getProfileById(userId).then(function(prof){
        notifyTelegram('💰 <b>YÊU CẦU NẠP TIỀN</b>\n👤 Tên: ' + escapeHtml((prof && prof.username) || '—') + '\n📧 Email: ' + escapeHtml((prof && prof.email) || '—') + '\n💵 Số tiền: ' + Number(amt).toLocaleString() + ' VND\n🏦 Mã chuyển khoản: ' + escapeHtml(transferContent) + '\n🌐 IP: ' + escapeHtml(getClientIp(req)) + '\n🕐 Thời gian: ' + formatVnTime(new Date()) + '\n🔗 Domain: ' + escapeHtml(getDomain(req)));
      }).catch(function(){});
      return res.json({
        id: depositId,
        userId,
        amount: amt,
        transferContent,
        bank: DEPOSIT_BANK_INFO.bank,
        account: DEPOSIT_BANK_INFO.account,
        holder: DEPOSIT_BANK_INFO.holder,
        qrUrl: `https://qr.sepay.vn/img?bank=BIDV&acc=${DEPOSIT_BANK_INFO.account}&template=compact&amount=${amt}&des=${encodeURIComponent(transferContent)}`,
        vietQrUrl: `https://img.vietqr.io/image/BIDV-${DEPOSIT_BANK_INFO.account}-qr_only.png?amount=${amt}&addInfo=${encodeURIComponent(transferContent)}&accountName=${encodeURIComponent(DEPOSIT_BANK_INFO.holder)}`,
        status: 'pending',
        note: 'Bang deposits chua ton tai, vui long chay SQL tao bang'
      });
    }

    // Bao Telegram: yeu cau nap tien (fire-and-forget)
    getProfileById(userId).then(function(prof){
      notifyTelegram('💰 <b>YÊU CẦU NẠP TIỀN</b>\n👤 Tên: ' + escapeHtml((prof && prof.username) || '—') + '\n📧 Email: ' + escapeHtml((prof && prof.email) || '—') + '\n💵 Số tiền: ' + Number(amt).toLocaleString() + ' VND\n🏦 Mã chuyển khoản: ' + escapeHtml(transferContent) + '\n🌐 IP: ' + escapeHtml(getClientIp(req)) + '\n🕐 Thời gian: ' + formatVnTime(new Date()) + '\n🔗 Domain: ' + escapeHtml(getDomain(req)));
    }).catch(function(){});
    res.json({
      id: data.id,
      userId,
      amount: data.amount,
      transferContent: data.transfer_content,
      bank: data.bank,
      account: data.account_number,
      holder: data.account_holder,
      qrUrl: `https://qr.sepay.vn/img?bank=BIDV&acc=${DEPOSIT_BANK_INFO.account}&template=compact&amount=${amt}&des=${encodeURIComponent(transferContent)}`,
      vietQrUrl: `https://img.vietqr.io/image/BIDV-${DEPOSIT_BANK_INFO.account}-qr_only.png?amount=${amt}&addInfo=${encodeURIComponent(transferContent)}&accountName=${encodeURIComponent(DEPOSIT_BANK_INFO.holder)}`,
      status: data.status,
      created_at: data.created_at
    });
  }catch(e){
    console.error('Deposit create error:', e);
    res.status(500).json({error: e.message});
  }
});

// API: Kiem tra trang thai lenh nap
app.get('/api/deposit/status/:id', async (req, res) => {
  try{
    const { id } = req.params;
    const { data, error } = await supabase.from('deposits').select('*').eq('id', id).single();
    if(error || !data) return res.status(404).json({error: 'Khong tim thay lenh nap'});
    res.json(data);
  }catch(e){ res.status(500).json({error: e.message}); }
});

// API: Lich su nap tien
app.get('/api/deposit/history', async (req, res) => {
  try{
    const userId = req.query.userId;
    if(!userId) return res.status(400).json({error: 'Thieu userId'});
    const { data, error } = await supabase.from('deposits').select('*').eq('user_id', userId).order('created_at', {ascending: false}).limit(20);
    if(error) return res.json([]);
    res.json(data);
  }catch(e){ res.status(500).json({error: e.message}); }
});





// API: Lay so du user - FIXED real profile
app.get('/api/user/balance', async (req, res) => {
  try{
    const userId = req.query.userId;
    if(!userId) return res.status(400).json({error: 'Thieu userId'});
    console.log('[API /api/user/balance] request for', userId);
    const profile = await getProfileById(userId);
    if(!profile){
      console.log('[API /api/user/balance] FAILED for', userId);
      return res.status(404).json({error:'Not found - auto-create failed, check logs', userId});
    }
    console.log('[API /api/user/balance] SUCCESS', profile.id, 'balance', profile.balance);
    res.json({balance: profile.balance||0, real_balance: profile.balance||0, demo_balance: profile.demo_balance||0, demoBalance: profile.demo_balance||0, realBalance: profile.balance||0, username: profile.username, id: profile.id, profile});
  }catch(e){ 
    console.log('[API /api/user/balance] exception', e.message);
    res.status(500).json({error:e.message}); 
  }
});

// DEBUG endpoint to check Supabase connectivity
app.get('/api/debug/check/:userId', async (req,res)=>{
  try{
    const userId = req.params.userId;
    const {data: countData, error: countErr} = await supabase.from('profiles').select('id', {count:'exact'}).limit(1);
    const {data: profile, error: selErr} = await supabase.from('profiles').select('*').eq('id', userId).maybeSingle();
    res.json({
      env: {
        url: process.env.SUPABASE_URL,
        serviceKeySet: !!process.env.SUPABASE_SERVICE_KEY,
        serviceKeyLen: process.env.SUPABASE_SERVICE_KEY?.length
      },
      countTest: {error: countErr?.message, count: countData?.length},
      selectTest: {error: selErr?.message, found: !!profile, profile: profile ? {id: profile.id, username: profile.username, balance: profile.balance} : null}
    });
  }catch(e){
    res.status(500).json({error:e.message});
  }
});


// API: Webhook Sepay - Tu dong duyet khi chuyen khoan thanh cong
// Sepay se gui POST den https://lotoshowpro.onrender.com/api/sepay/webhook
// Cau hinh trong Sepay dashboard: Webhook URL = https://lotoshowpro.onrender.com/api/sepay/webhook
app.post('/api/sepay/webhook', async (req, res) => {
  try{
    const payload = req.body;
    console.log('Sepay webhook received:', JSON.stringify(payload).slice(0, 1000));

    // Sepay co the gui 1 object hoac array, hoac co wrapper { data: {...} }
    let transaction = payload;
    if(payload.data) transaction = payload.data;
    if(Array.isArray(transaction)) transaction = transaction[0];

    // Lay thong tin giao dich
    const content = (transaction.content || transaction.description || transaction.transferContent || '').toString();
    const amount = parseInt(transaction.transferAmount || transaction.amount || transaction.transfer_amount || 0);
    const accountNumber = (transaction.accountNumber || transaction.account_number || '').toString();
    const transactionId = (transaction.id || transaction.referenceCode || transaction.reference_code || '').toString();
    const gateway = (transaction.gateway || transaction.bank || '').toString();

    if(!content || !amount){
      console.log('Webhook missing content or amount');
      return res.json({ success: false, message: 'Missing content or amount' });
    }

    // Chi xu ly giao dich vao (in) va dung tai khoan BIDV cua chung ta
    // Neu co nhieu tai khoan, kiem tra accountNumber
    if(accountNumber && accountNumber !== DEPOSIT_BANK_INFO.account && !accountNumber.includes(DEPOSIT_BANK_INFO.account)){
      console.log('Webhook account mismatch:', accountNumber);
      // Van tiep tuc xu ly neu content khop, de tranh truong hop Sepay gui accountNumber khac format
    }

    // Tim lenh nap dang pending co transfer_content nam trong content chuyen khoan
    // Vi du: content = "NAPABCD1234 chuyen tien" -> tim NAPABCD1234
    const contentLower = content.toLowerCase();
    
    // Lay tat ca lenh pending
    const { data: pendingDeposits, error } = await supabase.from('deposits').select('*').eq('status', 'pending').order('created_at', {ascending: false}).limit(50);
    
    if(error){
      console.log('Fetch pending deposits error:', error.message);
      return res.status(500).json({ success: false, error: error.message });
    }

    let matchedDeposit = null;
    for(const dep of pendingDeposits || []){
      const transferContentLower = (dep.transfer_content_lower || dep.transfer_content || '').toLowerCase();
      if(transferContentLower && contentLower.includes(transferContentLower)){
        matchedDeposit = dep;
        break;
      }
      // Thu tim theo id ngan gon neu content co chua id
      if(dep.id && contentLower.includes(dep.id.toLowerCase().slice(-6))){
        matchedDeposit = dep;
        break;
      }
    }

    // Neu khong tim thay theo content, thu parse content kieu NAPxxxx
    if(!matchedDeposit){
      const napMatch = content.match(/NAP[A-Z0-9]{4,12}/i);
      if(napMatch){
        const code = napMatch[0];
        const { data: depByCode } = await supabase.from('deposits').select('*').ilike('transfer_content', `%${code}%`).eq('status', 'pending').maybeSingle();
        if(depByCode) matchedDeposit = depByCode;
      }
    }

    if(!matchedDeposit){
      console.log('No matching deposit found for content:', content);
      return res.json({ success: true, message: 'No matching deposit, but webhook received', content, amount });
    }

    // Kiem tra so tien - cho phep chenh lech nho (do phi) hoac phai bang hoac lon hon
    if(amount < matchedDeposit.amount){
      console.log(`Amount mismatch: received ${amount} < expected ${matchedDeposit.amount} for ${matchedDeposit.id}`);
      // Van co the chap nhan neu amount >= 90% expected? Tam thoi yeu cau dung so tien
      // return res.json({ success: false, message: `Amount ${amount} less than expected ${matchedDeposit.amount}` });
    }

    // Cong tien cho user + cap nhat total_deposited
    const { data: profile } = await supabase.from('profiles').select('balance, total_deposited').eq('id', matchedDeposit.user_id).single();
    const currentBalance = profile ? (profile.balance || 0) : 0;
    const currentDeposited = profile ? (profile.total_deposited || 0) : 0;
    const newBalance = currentBalance + matchedDeposit.amount;
    const newDeposited = currentDeposited + matchedDeposit.amount;

    await supabase.from('profiles').update({ balance: newBalance, total_deposited: newDeposited }).eq('id', matchedDeposit.user_id);

    // Cap nhat trang thai deposit
    await supabase.from('deposits').update({
      status: 'success',
      sepay_transaction_id: transactionId,
      sepay_data: transaction,
      confirmed_at: new Date().toISOString(),
      received_amount: amount,
      received_content: content
    }).eq('id', matchedDeposit.id);

    // Ghi transaction
    await supabase.from('transactions').insert([{
      user_id: matchedDeposit.user_id,
      type: 'deposit',
      amount: matchedDeposit.amount,
      room_id: null,
      description: `Nap tien ${matchedDeposit.amount} VND - ${matchedDeposit.transfer_content} - Sepay ${transactionId}`
    }]);

    console.log(`Deposit success: ${matchedDeposit.id} for user ${matchedDeposit.user_id} +${matchedDeposit.amount} - new balance ${newBalance}`);

    // Bao Telegram: lenh nap da AUTO DUYET (SePay webhook) - fire-and-forget, khong chan response cho SePay
    getProfileById(matchedDeposit.user_id).then(function(prof){
      notifyTelegram('✅ <b>NẠP TIỀN ĐÃ ĐƯỢC DUYỆT (AUTO)</b>\n👤 Tên: ' + escapeHtml((prof && prof.username) || '—') + '\n📧 Email: ' + escapeHtml((prof && prof.email) || '—') + '\n💵 Số tiền: ' + Number(matchedDeposit.amount).toLocaleString() + ' VND\n🏦 Mã chuyển khoản: ' + escapeHtml(matchedDeposit.transfer_content || matchedDeposit.id) + '\n💰 Số dư mới: ' + Number(newBalance).toLocaleString() + ' xu\n🌐 IP (SePay webhook): ' + escapeHtml(getClientIp(req)) + '\n🕐 Thời gian: ' + formatVnTime(new Date()) + '\n🔗 Domain: ' + escapeHtml(getDomain(req)));
    }).catch(function(){});
    res.json({ success: true, message: 'Deposit confirmed', depositId: matchedDeposit.id, newBalance });
  }catch(e){
    console.error('Sepay webhook error:', e);
    res.status(500).json({ success: false, error: e.message });
  }
});

// API: Test webhook manual (de test)
app.post('/api/deposit/manual-confirm', async (req, res) => {
  try{
    const { depositId, secret } = req.body;
    // Simple secret check - ban co the doi
    if(secret !== 'loto123') return res.status(403).json({error: 'Invalid secret'});
    const { data: dep } = await supabase.from('deposits').select('*').eq('id', depositId).single();
    if(!dep) return res.status(404).json({error: 'Deposit not found'});
    if(dep.status === 'success') return res.json({message: 'Already success', deposit: dep});

    const { data: profile } = await supabase.from('profiles').select('balance, total_deposited').eq('id', dep.user_id).single();
    const newBalance = (profile.balance || 0) + dep.amount;
    const newDeposited = (profile.total_deposited || 0) + dep.amount;
    await supabase.from('profiles').update({ balance: newBalance, total_deposited: newDeposited }).eq('id', dep.user_id);
    await supabase.from('deposits').update({ status: 'success', confirmed_at: new Date().toISOString() }).eq('id', dep.id);
    await supabase.from('transactions').insert([{ user_id: dep.user_id, type: 'deposit', amount: dep.amount, description: `Manual confirm ${dep.transfer_content}` }]);
    res.json({ success: true, newBalance, deposit: dep });
  }catch(e){ res.status(500).json({error: e.message}); }
});




app.get('/api/tickets/generate', async (req,res)=>{
  // VE LOTO THAT: moi MAU = 6 tam ve, moi ve 15 so, 6 ve cua 1 mau gop lai dung het 1-90, doi mot khong trung so.
  // Mau KHAC NHAU thi trung so thoai mai (moi mau co bo 1-90 rieng).
  // Vi vay endpoint nay sinh theo BLOCK: 6 ve dau tien cung 1 mau, 6 ve tiep theo mau khac, ... (khong rai mau xen ke).
  // ?count=12 -> 2 mau x 6 ve. ?count=6 -> 1 mau x 6 ve (du bo 1-90). ?color=#ff007f&count=6 -> 6 ve hong du bo.
  // ?count=10 -> mau 1 du 6 ve + mau 2 lay 4 ve dau cua bo 6 (4 ve nay van khong trung nhau).
  // ?count>6 + ?color=1 mau -> chia block 6: block 2 la bo 1-90 moi (co the trung block 1, khong con cach nao khac).
  // ?roomId=... (tuy chon): ve moi con tranh so cua ve CUNG MAU da co trong phong do (best-effort).
  const count = Math.max(1, Math.min(100, parseInt(req.query.count||'6')||6));
  const defaultColors = ['#00d2ff','#FFD700','#ff007f','#39ff14','#ff6b35','#9c27b0','#00bcd4','#e91e63'];
  let colorsCycle;
  if(req.query.color) colorsCycle = [String(req.query.color)];
  else if(req.query.colors) colorsCycle = String(req.query.colors).split(',').map(x=>x.trim()).filter(Boolean);
  else colorsCycle = defaultColors;
  if(colorsCycle.length===0) colorsCycle = defaultColors;
  // Blocked: 6 ve / mau
  const colorsArray = [];
  const colorIndexArray = [];
  for(let i=0;i<count;i++){
    const ci = Math.floor(i/6) % colorsCycle.length;
    colorsArray.push(colorsCycle[ci]);
    colorIndexArray.push(ci);
  }
  let excludedByColor = null;
  if(req.query.roomId){
    try{
      const {data: _roomPlayers} = await supabase.from('room_players').select('ticket, ticket_color').eq('room_id', String(req.query.roomId));
      if(_roomPlayers && _roomPlayers.length>0) excludedByColor = collectUsedNumbersByColor(_roomPlayers);
    }catch(e){}
  }
  // Preset bo 36: ?preset=36 hoac ?set=36 -> tra dung bo 36 ve 6 mau co dinh, khong dung defaultColors.
  if(req.query.preset==='36' || req.query.set==='36' || req.query.preset==='bo-36'){
    let excluded36 = null;
    if(req.query.roomId) excluded36 = await collectExcludedByColorFromRoom(req.query.roomId);
    const tickets36 = generate36TicketSet(excluded36);
    return res.json({total: 36, colors: TICKET_SET_36_COLORS, tickets: tickets36});
  }
  const generated = generateTicketsForColors(colorsArray, excludedByColor);
  const tickets = generated.map((g,i)=> ({ticket: g.ticket, color: g.color, colorIndex: colorIndexArray[i]}));
  res.json({tickets});
});

// BO VE 36 - endpoint rieng, luon tra dung 36 ve theo 6 mau co dinh.
// GET /api/tickets/generate-36  (alias: /api/tickets/set-36)
// Query tuy chon: ?roomId=... -> ve moi tranh so cua ve CUNG MAU da co trong phong do (best-effort).
// Response: {total: 36, colors: [{name, color} x 6], tickets: [{ticket, color, colorName, colorIndex, indexInColor} x 36]}
async function handleGenerate36(req, res){
  const roomId = req.query.roomId;
  if(roomId){
    // PHONG THAT: tra ve bo chung da luu (hoac sinh + luu 1 lan neu phong cu chua co bo), KHONG sinh bo moi moi lan fetch.
    const tickets = await getOrCreateRoomTicketPool(roomId);
    return res.json({total: 36, colors: TICKET_SET_36_COLORS, tickets, roomId: String(roomId), sharedPool: true});
  }
  const excluded = await collectExcludedByColorFromRoom(null);
  const tickets = generate36TicketSet(excluded);
  res.json({total: 36, colors: TICKET_SET_36_COLORS, tickets});
}
app.get('/api/tickets/generate-36', handleGenerate36);
app.get('/api/tickets/set-36', handleGenerate36);

app.post('/api/rooms', async (req,res)=>{
  const {hostId, name, password, betAmount, maxPlayers, ticket, isDemo, gameType, gameId, roomId} = req.body;
  const _clientTicketsCreate = extractTicketsFromClient(req.body);
  const isCaro = (gameType==='caro' || gameId==='caro' || (name&&name.toLowerCase().includes('caro')) || (roomId&&roomId.startsWith('CARO-')));
  const id = roomId || (isCaro ? 'CARO-'+nanoid(6).toUpperCase() : 'LOTO-'+nanoid(6).toUpperCase());
  const fee = isCaro ? 10 : 20; // PHI PHONG RIENG TU TAO: Loto 20%, Caro giu 10%
  // BO 36 DUNG CHUNG: neu client gui kem bo 36 vua chon luc tao phong (ticketPool) thi luu lam bo chung cua phong.
  const _poolFromClient = !isCaro ? normalizeTicketPool(req.body.ticketPool || req.body.ticket_pool || req.body.pool36) : null;
  if(_poolFromClient) roomTicketPools.set(id, {tickets: _poolFromClient, createdAt: Date.now()});
  // VALIDATE VE: neu client gui ve len luc tao phong ma ve sai luat thi KHONG NHAN, khong tu sinh ve khac thay the.
  if(!isCaro && _clientTicketsCreate && _clientTicketsCreate.length===0){
    return res.status(400).json({ok:false, error:'Vé không hợp lệ: mỗi hàng phải có đúng 5 số, mỗi số phải nằm đúng khoảng của cột đó và không trùng số.'});
  }
  // Check if room already exists (for custom roomId)
  try{
    const {data: existing} = await supabase.from('rooms').select('id').eq('id', id).single();
    if(existing){
      if(_poolFromClient && !roomTicketPools.has(id)) roomTicketPools.set(id, {tickets: _poolFromClient, createdAt: Date.now()});
      return res.json(existing);
    }
  }catch(e){}
  const {data, error} = await supabase.from('rooms').insert({id, name: name||id, host_id:hostId, password: password||null, bet_amount:betAmount||0, max_players:maxPlayers||10, fee_percent:fee, status:'waiting', game_type: isCaro ? 'caro' : 'loto'}).select().single();
  if(error){
    // fallback if game_type column doesn't exist
    const {data: data2, error: error2} = await supabase.from('rooms').insert({id, name: name||id, host_id:hostId, password: password||null, bet_amount:betAmount||0, max_players:maxPlayers||10, fee_percent:fee, status:'waiting'}).select().single();
    if(error2) return res.status(500).json({error: error2});
    // continue with data2
    const username = await getUsernameById(hostId);
    const ticketColor = req.body.ticketColor || '#00d2ff';
    const is_demo = !!isDemo;
    if(!isCaro){
      const _list = (_clientTicketsCreate && _clientTicketsCreate.length>0) ? _clientTicketsCreate : [{ticket: generateLotoTicket(), color: ticketColor}];
      const _packed = packTicketsForDB(_list);
      await supabase.from('room_players').insert({room_id:id, user_id:hostId, username: username, ticket: _packed.ticket, ticket_color: _packed.ticket_color, is_bot:false, is_demo});
    }else{
      await supabase.from('room_players').insert({room_id:id, user_id:hostId, username: username, ticket: null, ticket_color: ticketColor||'#ff6b35', is_bot:false, is_demo});
      // init modular room for caro
      if(!global.modularRooms) global.modularRooms = new Map();
      global.modularRooms.set(id, {gameId:'caro', players:[{socketId:null, userId:hostId, username, isHost:true}], pot: betAmount||0, bets:{[hostId]:{amount:betAmount||0}}, board: Array(15).fill(0).map(()=>Array(15).fill('')), currentTurn:null, status:'waiting', betAmount: betAmount||0, isDemo: is_demo});
    }
    roomHosts.set(id, hostId);
    roomReadyStates.set(id, new Map());
    return res.json(data2);
  }
  const username = await getUsernameById(hostId);
  const ticketColor = req.body.ticketColor || (isCaro ? '#ff6b35' : '#00d2ff');
  let is_demo = !!isDemo;
  try{
    const profHost = await getProfileById(hostId);
    const betHost = betAmount||0;
    if(profHost){
      if((profHost.balance||0) >= betHost) is_demo = false;
      else if((profHost.demo_balance||0) >= betHost) is_demo = true;
      console.log(`[CREATE ROOM BUG1 FIX] host=${hostId} real=${profHost.balance} demo=${profHost.demo_balance} bet=${betHost} final is_demo=${is_demo}`);
    }
  }catch(e){}
  if(!isCaro){
    const _list2 = (_clientTicketsCreate && _clientTicketsCreate.length>0) ? _clientTicketsCreate : [{ticket: generateLotoTicket(), color: ticketColor}];
    const _packed2 = packTicketsForDB(_list2);
    await supabase.from('room_players').insert({room_id:id, user_id:hostId, username: username, ticket: _packed2.ticket, ticket_color: _packed2.ticket_color, is_bot:false, is_demo});
  }else{
    await supabase.from('room_players').insert({room_id:id, user_id:hostId, username: username, ticket: null, ticket_color: ticketColor, is_bot:false, is_demo});
    if(!global.modularRooms) global.modularRooms = new Map();
    global.modularRooms.set(id, {gameId:'caro', players:[{socketId:null, userId:hostId, username, isHost:true}], pot: betAmount||0, bets:{[hostId]:{amount:betAmount||0}}, board: Array(15).fill(0).map(()=>Array(15).fill('')), currentTurn:null, status:'waiting', betAmount: betAmount||0, isDemo: is_demo});
  }
  roomHosts.set(id, hostId);
  roomReadyStates.set(id, new Map());
  res.json(data);
});

// Alias for /api/rooms/create for Caro V3
app.post('/api/rooms/create', async (req,res)=>{
  req.body.hostId = req.body.hostId || req.body.host_id || req.body.userId;
  // forward to /api/rooms handler logic
  const {hostId, name, password, betAmount, maxPlayers, isDemo, gameType, gameId, roomId} = req.body;
  const isCaro = true;
  const id = roomId || 'CARO-'+nanoid(6).toUpperCase();
  const fee = 10;
  try{
    const {data: existing} = await supabase.from('rooms').select('*').eq('id', id).single();
    if(existing) return res.json(existing);
  }catch(e){}
  const {data, error} = await supabase.from('rooms').insert({id, name: name||id, host_id:hostId, password: password||null, bet_amount:betAmount||0, max_players:maxPlayers||8, fee_percent:fee, status:'waiting', game_type:'caro'}).select().single();
  if(error){
    const {data: data2, error: error2} = await supabase.from('rooms').insert({id, name: name||id, host_id:hostId, password: password||null, bet_amount:betAmount||0, max_players:maxPlayers||8, fee_percent:fee, status:'waiting'}).select().single();
    if(error2) return res.status(500).json({error: error2});
    const username = await getUsernameById(hostId);
    await supabase.from('room_players').insert({room_id:id, user_id:hostId, username, ticket: null, ticket_color: '#ff6b35', is_bot:false, is_demo: !!isDemo});
    if(!global.modularRooms) global.modularRooms = new Map();
    global.modularRooms.set(id, {gameId:'caro', players:[{userId:hostId, username, isHost:true}], pot: betAmount||0, bets:{}, board: Array(15).fill(0).map(()=>Array(15).fill('')), status:'waiting', betAmount});
    return res.json(data2);
  }
  const username = await getUsernameById(hostId);
  await supabase.from('room_players').insert({room_id:id, user_id:hostId, username, ticket: null, ticket_color: '#ff6b35', is_bot:false, is_demo: !!isDemo});
  if(!global.modularRooms) global.modularRooms = new Map();
  global.modularRooms.set(id, {gameId:'caro', players:[{userId:hostId, username, isHost:true}], pot: betAmount||0, bets:{}, board: Array(15).fill(0).map(()=>Array(15).fill('')), status:'waiting', betAmount});
  // Bao Telegram: co phong moi (fire-and-forget, khong chan response)
  getProfileById(hostId).then(function(prof){
    notifyTelegram('🎲 <b>PHÒNG MỚI ĐƯỢC TẠO</b>\n👤 Chủ phòng: ' + escapeHtml((prof && prof.username) || username || '—') + '\n📧 Email: ' + escapeHtml((prof && prof.email) || '—') + '\n🎲 Tên phòng: ' + escapeHtml(name || (data && data.name) || id) + '\n💰 Tiền cược: ' + Number(betAmount||0).toLocaleString() + ' xu\n👥 Tối đa: ' + (maxPlayers || '—') + ' người\n🎮 Loại game: ' + escapeHtml(gameType || gameId || 'loto') + (isDemo ? ' (DEMO)' : '') + '\n🌐 IP: ' + escapeHtml(getClientIp(req)) + '\n🕐 Thời gian: ' + formatVnTime(new Date()) + '\n🔗 Domain: ' + escapeHtml(getDomain(req)));
  }).catch(function(){});
  res.json(data);
});


app.get('/api/rooms', async (req,res)=>{
  try{
    const {data: rooms, error} = await supabase.from('rooms').select('*').order('created_at', {ascending:false}).limit(100);
    if(error) return res.status(500).json({error: error.message});
    
    // Lọc phòng đang hoạt động (chưa finished hoặc finished trong 5 phút gần đây để vẫn hiện)
    const now = new Date();
    const activeRooms = [];
    
    for(const room of rooms || []){
      // Bỏ phòng SOLO? Giữ lại phòng riêng thôi, bỏ SOLO khỏi danh sách chung
      if(room.id && room.id.startsWith('SOLO-')) continue;
      // Lấy số người chơi - NEU QUERY LOI thi KHONG xoa phong, KHONG ket luan phong trong.
      // Truoc day players=null (do loi) bi tinh la 0 nguoi -> GET /api/rooms XOA LUON phong dang co nguoi.
      const {data: players, error: playersError} = await supabase.from('room_players').select('user_id, is_bot, is_demo').eq('room_id', room.id);
      if(playersError){
        console.log(`[GET-ROOMS] Khong doc duoc players cua phong ${room.id}, bo qua lan nay (KHONG xoa):`, playersError.message);
        continue;
      }
      // ===== HIEN THI THEO NGUOI DANG ONLINE THAT (socket) =====
      // room_players trong DB khong duoc don khi nguoi choi tat app / mat mang ->
      // dem theo DB se hien phong ma (khong con ai nhung van hien), va truoc day
      // GET /api/rooms con XOA phong khi dem = 0. Gio lay nguon su that la socket dang join phong.
      let presentIds = new Set();
      try{
        const socketsInRoom = await io.in(room.id).fetchSockets();
        for(const s of socketsInRoom){ if(s.data && s.data.userId) presentIds.add(s.data.userId); }
      }catch(e){}
      const realPlayers = (players || []).filter(p=>!p.is_bot && presentIds.has(p.user_id));
      const totalPlayers = (players || []).filter(p=>presentIds.has(p.user_id)).length;

      // Phong finished qua 10 phut chi an khi khong con nguoi that nao - con nguoi cho van sau thi van hien.
      if(room.status === 'finished'){
        const updatedAt = room.updated_at ? new Date(room.updated_at) : new Date(room.created_at);
        const diffMinutes = (now - updatedAt) / 1000 / 60;
        if(diffMinutes > 10 && realPlayers.length === 0) continue;
      }

      // ===== TRANG THAI ONLINE / OFFLINE - tinh tu socket that, KHONG luu DB =====
      // online = co it nhat 1 nguoi that dang ket noi trong phong.
      // KHONG luu cot status vao DB: cot DB se loi thoi ngay khi server crash, mat
      // su kien leave, hoac user reconnect - con socket la nguon su that tuoi nhat.
      // Phong offline bi loc khoi danh sach chung.
      const onlineCount = realPlayers.length;
      const online = onlineCount > 0;
      if(!online){
        continue;
      }
      // Lấy tiến trình từ activeGames
      let drawnCount = 0;
      let progress = 0;
      let isPlaying = false;
      const game = activeGames.get(room.id);
      if(game){
        drawnCount = game.drawn ? game.drawn.length : 0;
        progress = Math.round((drawnCount / 90) * 100);
        isPlaying = !!game.isDrawing;
      } else {
        // Nếu không có trong activeGames, thử lấy từ rooms.current_numbers nếu có
        if(room.current_numbers && Array.isArray(room.current_numbers)){
          drawnCount = room.current_numbers.length;
          progress = Math.round((drawnCount / 90) * 100);
        }
      }
      
      activeRooms.push({
        id: room.id,
        name: room.name || 'Phòng '+room.id,
        hasPassword: !!(room.password),
        has_password: !!(room.password),
        playerCount: realPlayers.length,
        realPlayersCount: realPlayers.length,
        totalPlayers: totalPlayers,
        online: true, // chi phong online moi duoc tra ve; phong offline da bi loc o tren
        onlineCount: onlineCount,
        maxPlayers: 10, // ép tất cả phòng lên 10 người
        bet_amount: room.bet_amount || room.bet || 0,
        isDemoRoom: (players || []).filter(p=>!p.is_bot).length ? !(players || []).some(p=>!p.is_bot && !p.is_demo) : null,
        requiresRealBalance: (players || []).some(p=>!p.is_bot && !p.is_demo),
        fee: room.fee_percent || room.fee || 6,
        status: room.status || 'waiting',
        reserveCount: getReserveUserIds(room.id).length,
        canJoinAsReserve: (room.status === 'playing' || room.status === 'counting') && realPlayers.length < 10,
        drawnCount: drawnCount,
        progress: progress,
        isPlaying: isPlaying,
        created_at: room.created_at,
        host_id: room.host_id
      });
    }
    
    // Sắp xếp: đang chơi lên đầu, rồi theo số người
    activeRooms.sort((a,b)=>{
      if(a.isPlaying && !b.isPlaying) return -1;
      if(!a.isPlaying && b.isPlaying) return 1;
      return b.playerCount - a.playerCount;
    });
    
    res.json({rooms: activeRooms, count: activeRooms.length});
  }catch(e){
    console.log('get active rooms error', e.message);
    res.status(500).json({error: e.message});
  }
});

app.get('/api/rooms/:roomId/taken-tickets', async (req,res)=>{
  const {roomId} = req.params;
  try{
    const {data: players, error} = await supabase.from('room_players').select('ticket, ticket_color').eq('room_id', roomId);
    if(error) return res.status(500).json({error: error.message});
    const takenTickets = flattenTakenTickets(players||[]);
    res.json({roomId, takenTickets, count: takenTickets.length});
  }catch(e){
    res.status(500).json({error: e.message});
  }
});

// Alias ro rang cho bo chung cua phong (cung du lieu voi generate-36?roomId=...).
app.get('/api/rooms/:roomId/ticket-pool', async (req,res)=>{
  try{
    const tickets = await getOrCreateRoomTicketPool(req.params.roomId);
    res.json({total: 36, colors: TICKET_SET_36_COLORS, tickets, roomId: String(req.params.roomId), sharedPool: true});
  }catch(e){
    res.status(500).json({error: e.message});
  }
});

app.get('/api/rooms/:roomId', async (req,res)=>{
  const {roomId} = req.params;
  try{
    const {data: room, error} = await supabase.from('rooms').select('*').eq('id', roomId).single();
    if(error) return res.status(404).json({error: 'Phong khong ton tai'});
    const {data: players} = await supabase.from('room_players').select('*').eq('room_id', roomId);
    const hasBots = players ? players.some(p=>p.is_bot) : false;
    const realPlayers = players ? players.filter(p=>!p.is_bot) : [];
    const game = activeGames.get(roomId);
    const isPlaying = room.status === 'playing' || (game && game.isDrawing);
    // ==== NEW: return hostId, status, isPlaying, ready states ====
    const hostIdForReady = room.host_id || roomHosts.get(roomId) || null;
    const playersWithReady = attachReady(roomId, players, hostIdForReady);
    const roomIsDemo = getRoomIsDemo(players, hostIdForReady);
    res.json({
      ...room, 
      players: playersWithReady, 
      hasBots, 
      realPlayersCount: realPlayers.length, 
      totalPlayers: players ? players.length : 0,
      hostId: room.host_id || roomHosts.get(roomId) || null,
      host_id: room.host_id || roomHosts.get(roomId) || null,
      isDemoRoom: roomIsDemo,
      requiresRealBalance: roomIsDemo === false,
      status: room.status,
      isPlaying,
      reserveUserIds: getReserveUserIds(roomId),
      reserveCount: getReserveUserIds(roomId).length,
      audioMode: roomAudioModes.get(roomId) || room.audio_mode || DEFAULT_AUDIO_MODE
    });
  }catch(e){
    res.status(500).json({error: e.message});
  }
});


// ===== FIX REJOIN: app mo lai hoi server minh dang o phong nao + ve nao =====
// GET /api/users/:userId/active-room -> {roomId, room, ticket, ticketColor}
// Client dung cai nay de tu dong join-room lai ma khong can nho roomId truoc do.
app.get('/api/users/:userId/active-room', async (req, res) => {
  try {
    const { userId } = req.params;
    const { data: rows } = await supabase.from('room_players').select('room_id, ticket, ticket_color').eq('user_id', userId);
    if (!rows || rows.length === 0) return res.json({ ok: true, roomId: null });
    // Uu tien: playing > counting > waiting > finished - duyet theo thu tu rows tra ve
    for (const row of rows) {
      const { data: room } = await supabase.from('rooms').select('*').eq('id', row.room_id).single();
      if (!room) continue;
      if (room.status === 'finished') continue; // phong da xong thi khong tu dong keo ve (de client tu chon doi van sau / tao phong moi, van giu ve qua my-ticket)
      const _nt = normalizePlayerTickets({ticket: row.ticket, ticket_color: row.ticket_color});
      return res.json({ ok: true, roomId: room.id, room, ticket: row.ticket, ticketColor: row.ticket_color, tickets: _nt.map(x=>({ticket:x.ticket, color:x.color})), ticketCount: _nt.length||1 });
    }
    // Chi con phong finished -> tra phong finished gan nhat de client hien "doi van sau" + giu ve cu
    const { data: room } = await supabase.from('rooms').select('*').eq('id', rows[0].room_id).single();
    const _nt0 = normalizePlayerTickets({ticket: rows[0].ticket, ticket_color: rows[0].ticket_color});
    return res.json({ ok: true, roomId: rows[0].room_id, room: room || null, ticket: rows[0].ticket, ticketColor: rows[0].ticket_color, tickets: _nt0.map(x=>({ticket:x.ticket, color:x.color})), ticketCount: _nt0.length||1, isFinished: true });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// ===== SOCKET.IO GAME LOOP =====
const activeGames = new Map();
// WINNER ANNOUNCE: banner ten nguoi thang song 10s (hien sau 500ms) + confetti 9s.
// game-finished-can-restart CHI duoc gui SAU khi banner tat, neu khong client auto-ready/auto-start
// se ep vao van moi khi banner van dang hien, nut San sang / Cho san sang bi hien trong luc quay so.
const WINNER_ANNOUNCE_MS = 10500;
const DEFAULT_AUDIO_MODE = 'VOICE'; // MAC DINH: Giong doc so. MUSIC = Giong hat (nhac Lo To). Deploy lai / phong moi deu ve VOICE tru khi host doi.
const roomAudioModes = new Map(); // audio mode sync (RAM, mat khi restart — lua chon cua host duoc persist xuong DB o change-audio-mode)
function _resolveAudioMode(roomId, room){
  const m = roomAudioModes.get(roomId) || (room && room.audio_mode);
  return (m === 'MUSIC' || m === 'VOICE') ? m : DEFAULT_AUDIO_MODE;
}
const roomReadyStates = new Map(); // roomId -> Map(userId -> isReady)
// AUTO-KICK AFK (30s): chi kick khi waiting + chua san sang + KHONG dang doi ve.
// roomChangingStates: roomId -> Map(userId -> true) — server la source of truth, khong chi broadcast.
// roomNotReadySince: roomId -> Map(userId -> timestamp ms) — moc bat dau tinh 30s chua san sang.
// Khi dang doi ve: tam dung dem (xoa moc). Khi het doi ve ma van chua san sang: bat dau dem lai tu 0.
// Khi san sang: xoa moc. Khi vao phong / doi ve xong ma van chua san sang: bat dau dem.
const roomChangingStates = new Map();
const roomChangingSince = new Map(); // roomId -> Map(userId -> timestamp) — de phat hien changing:true bi ket (client quen gui changing:false)
const roomNotReadySince = new Map();
const roomOfflineSince = new Map(); // roomId -> Map(userId -> timestamp) — moc lan dau thay OFFLINE + chua san sang (quet theo socket that trong phong, khong theo reconnectingPlayers vi cai do bi xoa khi giu ghe)
const AUTO_KICK_NOT_READY_MS = 300 * 1000;
function _getRoomMap(map, roomId){ if(!map.has(roomId)) map.set(roomId, new Map()); return map.get(roomId); }
function _markNotReadySince(roomId, userId){ _getRoomMap(roomNotReadySince, roomId).set(userId, Date.now()); }
function _clearNotReadySince(roomId, userId){ const m = roomNotReadySince.get(roomId); if(m) m.delete(userId); }
function _clearOfflineSince(roomId, userId){ const m = roomOfflineSince.get(roomId); if(m) m.delete(userId); }
// AUTO-KICK FIX: xoa toan bo moc dem cua phong. Goi khi van bat dau va khi van ket thuc,
// de thoi gian chua san sang chi tinh tu sau van, khong tinh don tu truoc/trong van.
function _resetAutoKickMarks(roomId){ roomNotReadySince.delete(roomId); roomOfflineSince.delete(roomId); }
// Nguoi nay con socket song dang o trong phong khong (chong timer reconnect cu kick nguoi da online lai)
function _isUserPresentInRoom(roomId, userId){
  try{
    const sids = connectedUserSockets.get(userId);
    if(sids){ for(const sid of sids){ const skt = io.sockets.sockets.get(sid); if(skt && skt.connected && skt.rooms && skt.rooms.has(roomId)) return true; } }
  }catch(e){}
  return false;
}
function _setChanging(roomId, userId, changing){
  const m = _getRoomMap(roomChangingStates, roomId);
  if(changing){ m.set(userId, true); _getRoomMap(roomChangingSince, roomId).set(userId, Date.now()); _clearNotReadySince(roomId, userId); }
  else { m.delete(userId); const cm = roomChangingSince.get(roomId); if(cm) cm.delete(userId); }
}
function _isActuallyChanging(roomId, userId){
  const m = roomChangingStates.get(roomId);
  if(!(m && m.get(userId))) return false;
  // CHANGING KET: client mo man doi ve roi khong gui changing:false (tat modal / loi frontend)
  // -> qua 120s thi coi nhu KHONG con doi ve nua, de sweep gieo moc + kick sau 30s tiep theo.
  const sinceMap = roomChangingSince.get(roomId);
  const since = sinceMap ? sinceMap.get(userId) : null;
  if(since && Date.now() - since > 120 * 1000){
    console.log(`[AUTO-KICK] ${roomId} - ${userId} changing:true ket >120s, coi nhu khong doi ve`);
    _setChanging(roomId, userId, false);
    return false;
  }
  return true;
}
const roomHosts = new Map(); // roomId -> hostId cache
const connectedUserSockets = new Map(); // userId -> Set(socketId) for private chat
const pendingFriendRequests = new Map(); // key: toUserId_fromUserId -> request data

// ===== DU BI (RESERVE): vao phong khi dang quay so / dem nguoc =====
// - Nguoi moi vao luc phong playing/counting: KHONG bi chan nua, vao o vi tri DU BI cho van sau.
// - Du bi van co row room_players + ve nhu nguoi thuong (de van sau bam San sang choi luon),
//   nhung KHONG nam trong game.players/originalPlayers cua van dang quay:
//   khong xet win, khong tinh pot, khong bi tru tien, khong tinh vao expectedAcks (sync audio).
// - Chi luu trong RAM theo roomId (khong doi DB). Van ket thuc -> promoteReservePlayers()
//   xoa khoi danh sach du bi, tu do la nguoi choi thuong, bam San sang duoc.
// - Phong SOLO- khong nhan du bi (giu chan nhu cu).
const roomReservePlayers = new Map(); // roomId -> Set(userId)
function isReservePlayer(roomId, userId){
  if(!roomId || !userId) return false;
  const s = roomReservePlayers.get(roomId);
  return !!(s && s.has(userId));
}
function addReservePlayer(roomId, userId){
  if(!roomId || !userId) return;
  if(!roomReservePlayers.has(roomId)) roomReservePlayers.set(roomId, new Set());
  roomReservePlayers.get(roomId).add(userId);
}
function removeReservePlayer(roomId, userId){
  const s = roomReservePlayers.get(roomId);
  if(!s) return;
  s.delete(userId);
  if(s.size===0) roomReservePlayers.delete(roomId);
}
function getReserveUserIds(roomId){
  const s = roomReservePlayers.get(roomId);
  return s ? Array.from(s) : [];
}
// Nguoi that DANG CHOI van nay (loai du bi) - dung cho sync/last-man/dem nguoi trong van.
function filterPlayingRealPlayers(roomId, players){
  return (players || []).filter(p=> !p.is_bot && !isReservePlayer(roomId, p.user_id));
}
// Loai du bi khoi danh sach dua vao game.players (giu bot).
function excludeReserveFromGamePlayers(roomId, players){
  return (players || []).filter(p=> p.is_bot || !isReservePlayer(roomId, p.user_id));
}
// Van ket thuc: du bi -> nguoi choi thuong. Tra ve danh sach userId vua duoc thang.
// Chi xoa trang thai du bi, KHONG tu ready - ho tu bam San sang nhu yeu cau.
function promoteReservePlayers(roomId, reason, notify){
  // AUTO-KICK FIX: van ket thuc (ke ca khong co du bi) -> xoa moc cu, dem lai tu dau sau van.
  // waiting_leave khong phai ket thuc van nen khong reset, tranh gia han AFK cho nguoi con lai.
  if(reason !== 'waiting_leave') _resetAutoKickMarks(roomId);
  const ids = getReserveUserIds(roomId);
  if(ids.length===0) return ids;
  roomReservePlayers.delete(roomId);
  console.log(`[RESERVE PROMOTE] ${roomId} - ${ids.length} reserve -> normal player (${reason||'game_end'}): ${ids.join(',')}`);
  if(notify !== false){
    const _msg = '🪑 Ván đã kết thúc! Người dự bị giờ có thể bấm Sẵn sàng để chơi ván sau.';
    io.to(roomId).emit('reserve-promoted', {roomId, userIds: ids, message: _msg});
    io.to(roomId).emit('toast', {message: _msg, type:'info'});
  }
  return ids;
}
// ===== WIN-LIMIT AM THAM: win 3 van lien tuc -> khoa win 3 van tiep theo, sau do moi mo lai =====
 // - Chi luu trong RAM theo roomId, khong doi DB, khong gui bat cu toast / thong bao nao cho client.
 // - Win 3 van LIEN TUC (thua 1 van khi chua bi khoa thi reset streak ve 0) => bi khoa.
 // - Bi khoa = 3 van tiep theo KHONG DUOC WIN, du ve co du hang:
 //   + Trong 3 van bi khoa, server NE SO truoc: khong quay so lam ho du hang (hang da co 4/5 con).
 //   + Neu het so an toan (tat ca so con lai deu la so nguy hiem) thi van quay so do,
 //     nhung filter win o drawNext se bo qua ho (coi nhu chua win) de khoa van du 3 van.
 //     KHONG mo khoa som vi het so an toan, KHONG mo khoa som vi co nguoi khac win.
 //   + Moi van ket thuc ma nguoi bi khoa CO THAM GIA (nguoi khac win / bot win / hoa) thi tru 1
 //     vao remaining. Du 3 van thi tu dong MO LAI, streak reset ve 0. Van thu 4 tro di duoc win binh thuong.
 // - Nguoi bi khoa van choi, van mat cuoc nhu nguoi thua neu co nguoi khac win van do.
 // - Phong SOLO- mien. Bot win / hoa SOLO khong tinh vao streak.
 // - Last-man: neu chi con 1 nguoi thi van cho win de khong ket game. Van do van tinh la 1 van
 //   da choi cho nguoi bi khoa (tru remaining) neu ho la nguoi bi khoa, hoac tinh la 1 van win
 //   (tang streak) neu ho chua bi khoa.
 // - Roi phong / rot mang / bi kick: GIU NGUYEN streak + khoa cua nguoi do trong phong do,
 //   de khong lach khoa bang cach roi roi vao lai. Khoa chi dem theo van THAM GIA, nen giu lai
 //   khong anh huong nguoi con lai. Khi phong bi xoa thi roomWinLimit.delete(roomId) se don sach.
const MAX_CONSECUTIVE_WINS = 3;
const LOCKED_GAMES = 3;
const roomWinLimit = new Map(); // roomId -> { streaks: Map<userId, number>, blocked: Map<userId, { remaining: number }> }
function getWinLimitState(roomId){
  if(!roomWinLimit.has(roomId)) roomWinLimit.set(roomId, { streaks: new Map(), blocked: new Map() });
  return roomWinLimit.get(roomId);
}
function isWinBlocked(roomId, userId){
  if(!roomId || !userId) return false;
  if(String(roomId).startsWith('SOLO-')) return false;
  const st = roomWinLimit.get(roomId);
  return !!(st && st.blocked.has(userId));
}
// Tru 1 van khoa cho nhung nguoi bi khoa co tham gia van nay. Tra ve Set userId da bi khoa TU TRUOC van nay.
// Chi goi 1 lan / van ket thuc. Nguoi bi khoa thua van nay KHONG bi reset streak - streak giu = 3
// cho den khi het 3 van khoa thi moi reset ve 0.
function consumeLockedGames(roomId, participantIds){
  const st = roomWinLimit.get(roomId);
  if(!st || st.blocked.size===0) return new Set();
  const blockedBefore = new Set(st.blocked.keys());
  const parts = new Set((participantIds||[]).filter(Boolean));
  for(const uid of Array.from(blockedBefore)){
    if(!parts.has(uid)) continue; // khong tham gia van nay thi khong tru
    const info = st.blocked.get(uid);
    if(!info) continue;
    info.remaining = (info.remaining||0) - 1;
    if(info.remaining <= 0){
      st.blocked.delete(uid);
      st.streaks.set(uid, 0);
      console.log(`[WIN-LIMIT RELEASE] ${roomId} - ${uid} released after ${LOCKED_GAMES} locked games`);
    }else{
      st.streaks.set(uid, MAX_CONSECUTIVE_WINS); // giu streak = 3 trong thoi gian bi khoa
      console.log(`[WIN-LIMIT LOCKED GAME] ${roomId} - ${uid} played locked game, remaining=${info.remaining}`);
    }
  }
  return blockedBefore;
}
function applyBingoWinToLimit(roomId, winnerIds, allRealIds){
  if(!roomId || String(roomId).startsWith('SOLO-')) return;
  if(!winnerIds || winnerIds.length===0) return;
  const st = getWinLimitState(roomId);
  const realList = Array.from(new Set((allRealIds||[]).filter(Boolean)));
  const winnerSet = new Set(winnerIds);
  // 1. Tru 1 van khoa cho nguoi DA BI KHOA TU TRUOC van nay va co tham gia van nay.
  const blockedBefore = consumeLockedGames(roomId, realList);
  // 2. Cap nhat streak cho nguoi KHONG BI KHOA TU TRUOC van nay.
  // Nguoi bi khoa tu truoc: du thua hay win (truong hop dac biet tat ca deu bi khoa / last-man)
  // deu da duoc tru remaining o buoc 1, KHONG tang streak, KHONG reset streak som.
  for(const uid of realList){
    if(blockedBefore.has(uid)) continue;
    if(!winnerSet.has(uid)) st.streaks.set(uid, 0);
  }
  for(const uid of winnerIds){
    if(blockedBefore.has(uid)) continue;
    const nv = (st.streaks.get(uid)||0) + 1;
    st.streaks.set(uid, nv);
    if(nv >= MAX_CONSECUTIVE_WINS){
      st.blocked.set(uid, { remaining: LOCKED_GAMES });
      console.log(`[WIN-LIMIT BLOCK] ${roomId} - ${uid} blocked after ${nv} consecutive wins, locked next ${LOCKED_GAMES} games`);
    }
  }
}
function applyBotWinToLimit(roomId, allRealIds){
  if(!roomId || String(roomId).startsWith('SOLO-')) return;
  const st = getWinLimitState(roomId);
  const realList = Array.from(new Set((allRealIds||[]).filter(Boolean)));
  // Bot win = 1 van ket thuc, nguoi bi khoa co tham gia thi tru 1 van khoa.
  const blockedBefore = consumeLockedGames(roomId, realList);
  for(const uid of realList){
    if(blockedBefore.has(uid)) continue; // da tru remaining, giu streak = 3 den khi het khoa
    st.streaks.set(uid, 0); // nguoi khong bi khoa thua van nay -> reset streak
  }
}
// WIN-LIMIT NE-SO (giu nguyen co che cu, chi doi dieu kien mo khoa):
// - Nguoi bi khoa KHONG bi loc win ngay. Thay vao do, khi quay so, server NE so ma
//   ve cua ho dang cho o nhung hang da co du 4 con (so thu 5 se lam ho du hang).
//   So do bi day xuong cuoi hang doi, quay so khac truoc.
// - Neu toan bo so con lai deu la so nguy hiem thi KHONG mo khoa som, van quay so do.
//   Filter win o drawNext se bo qua nguoi bi khoa de khoa van du 3 van.
function releaseAllWinLimitBlocks(roomId, reason){
  if(!roomId) return;
  const st = roomWinLimit.get(roomId);
  if(!st || st.blocked.size===0) return;
  for(const uid of Array.from(st.blocked.keys())){
    st.blocked.delete(uid);
    st.streaks.set(uid, 0);
    console.log(`[WIN-LIMIT RELEASE] ${roomId} - ${uid} released (${reason})`);
  }
}
// Tap so NGUY HIEM: so ma neu quay ra se lam nguoi bi chan du 1 hang (hang da co 4/5 con).
function getBlockedDangerNumbers(roomId, game){
  const danger = new Set();
  if(!roomId || !game) return danger;
  const st = roomWinLimit.get(roomId);
  if(!st || st.blocked.size===0) return danger;
  const drawnSet = game.drawnSet || new Set(game.drawn || []);
  for(const p of (game.players || [])){
    if(p.is_bot) continue;
    if(!st.blocked.has(p.user_id)) continue;
    for(const t of normalizePlayerTickets(p)){
      const ticket = t.ticket;
      if(!ticket) continue;
      for(let r=0; r<3; r++){
        const row = ticket[r];
        if(!row) continue;
        const rowNums = row.filter(v=> v!==null && v!==undefined);
        if(rowNums.length !== 5) continue;
        const hit = rowNums.filter(n=> drawnSet.has(n));
        if(hit.length === 4){
          const missing = rowNums.find(n=> !drawnSet.has(n));
          if(missing !== undefined && missing !== null) danger.add(missing);
        }
      }
    }
  }
  return danger;
}
// Chon so ke tiep: neu so ke tiep la so nguy hiem cua nguoi bi chan thi doi cho
// voi so an toan gan nhat phia sau. Neu khong con so an toan thi GIU KHOA va quay nhu thuong -
// filter win se lo phan con lai, khong mo khoa som.
function pickNextNumberAvoidingBlocked(roomId, game){
  const idx = game.currentIdx;
  const next = game.allNumbers[idx];
  const danger = getBlockedDangerNumbers(roomId, game);
  if(danger.size===0 || !danger.has(next)) return next;
  for(let j=idx+1; j<game.allNumbers.length; j++){
    if(!danger.has(game.allNumbers[j])){
      const tmp = game.allNumbers[idx];
      game.allNumbers[idx] = game.allNumbers[j];
      game.allNumbers[j] = tmp;
      console.log(`[WIN-LIMIT NE-SO] ${roomId} - deferred dangerous number ${next}, drew ${game.allNumbers[idx]} instead`);
      return game.allNumbers[idx];
    }
  }
  console.log(`[WIN-LIMIT NE-SO] ${roomId} - no safe numbers left, KEEP BLOCK (remaining counts by finished game), drawing ${next} - win filter will skip blocked`);
  return next;
}
function onWinLimitPlayerLeft(roomId, leftUserId){
  // GIU NGUYEN streak + khoa: khoa dem theo van tham gia, roi phong khong lam mat khoa,
  // khong anh huong nguoi con lai (khong con waitingFor). Khong xoa o day.
  return;
}

// ===== RECONNECT GRACE - tự động thử lại 3 lần trước khi đá =====
const reconnectingPlayers = new Map();
const pendingDisconnectTimers = new Map(); // key roomId:userId -> timeout, debounce disconnect 4s de loc nhieu mang thoang qua (doi WiFi/4G, lock man hinh)
// ===== HELPERS: che do phong (that/demo) + badge san sang + doi cuoc =====
// Mode phong lay theo HOST: host choi that => phong that, host choi demo => phong demo.
// Khong cho lan lon that/demo trong cung 1 phong.
function getRoomIsDemo(players, hostId){
  const real = (players || []).filter(p => !p.is_bot);
  if(!real.length) return null; // phong trong, chua xac dinh mode
  const host = hostId ? real.find(p => p.user_id === hostId) : null;
  if(host) return !!host.is_demo;
  // Host da roi: neu con ai choi that thi coi la phong that
  return !real.some(p => !p.is_demo);
}
// Gan them isReady / isHost / readyBadge cho tung ve de frontend ve badge len tam ve.
// Chu phong mac dinh isReady=true (khong can bam San sang), khach chua bam thi false.
function attachReady(roomId, players, hostId){
  const m = roomReadyStates.get(roomId);
  const host = hostId || roomHosts.get(roomId);
  return (players || []).map(p => {
    const isHost = host ? p.user_id === host : false;
    const isReserve = isReservePlayer(roomId, p.user_id);
    const isReady = isReserve ? false : (isHost ? true : (m ? !!m.get(p.user_id) : false));
    // FIX 1: Server la source of truth cho online - client dong bo _disconnectedPlayers tu day,
    // chua khoi ve bi ket mo khi player-reconnected bi miss / den sai thu tu.
    // Bot luon online. Nguoi that online khi khong nam trong reconnectingPlayers VA con socket.
    const _key = `${roomId}:${p.user_id}`;
    const isDisconnected = !p.is_bot && reconnectingPlayers.has(_key);
    const isOnline = p.is_bot ? true : !isDisconnected;
    return { ...p, isReady, isHost, isReserve, isSpectator: isReserve, reserveBadge: isReserve, isOnline, isDisconnected, readyBadge: isReady,
      readyBadgeText: isHost ? '👑 Chủ phòng' : (isReserve ? '🪑 Dự bị - chờ ván sau' : (isReady ? '✅ Đã sẵn sàng' : '⏳ Chưa sẵn sàng')) };
  });
}
// ===== HOST: tu dong chuyen chu phong + tu chua host cu (host_id tro toi nguoi da roi) =====
// 1 nguon that duy nhat cho host: rooms.host_id. Neu host_id null hoac tro toi nguoi da roi phong
// thi gan cho nguoi that vao som nhat con lai. Duoc goi o join / start / leave / kick / finalize.
async function ensureRoomHost(roomId){
  try{
    const { data: room } = await supabase.from('rooms').select('*').eq('id', roomId).single();
    if(!room) return null;
    const { data: players } = await supabase.from('room_players').select('*').eq('room_id', roomId).order('created_at', {ascending:true});
    const real = (players || []).filter(p=>!p.is_bot);
    if(!real.length) return room.host_id || null;
    const hostStillHere = room.host_id && real.some(p=>p.user_id===room.host_id);
    if(hostStillHere){ roomHosts.set(roomId, room.host_id); return room.host_id; }
    const newHost = real.find(p=> !isReservePlayer(roomId, p.user_id)) || real[0]; // uu tien nguoi dang choi, du bi chi lam host khi khong con ai khac
    await supabase.from('rooms').update({host_id: newHost.user_id}).eq('id', roomId);
    roomHosts.set(roomId, newHost.user_id);
    if(roomReadyStates.has(roomId)) roomReadyStates.get(roomId).delete(room.host_id);
    return newHost.user_id;
  }catch(e){ console.log('ensureRoomHost error', e.message); return roomHosts.get(roomId) || null; }
}
// Gui lai players-update + room-info voi isReady/isHost moi nhat cho ca phong.
async function broadcastPlayersWithReady(roomId){
  try{
    const { data: room } = await supabase.from('rooms').select('*').eq('id', roomId).single();
    if(!room) return;
    const { data: players } = await supabase.from('room_players').select('*').eq('room_id', roomId);
    io.to(roomId).emit('players-update', attachReady(roomId, players || [], room.host_id || roomHosts.get(roomId)));
    io.to(roomId).emit('room-info', { ...room, hostId: room.host_id, host_id: room.host_id });
  }catch(e){ console.log('broadcastPlayersWithReady error', e.message); }
}
// ==== AUTO-KICK NGUOI CHOI KHONG SAN SANG QUA 30s ====
// Dung chung 1 luong xoa nhu kick-player tay: xoa row room_players, xoa ready/changing,
// emit player-kicked (reason:'auto_not_ready') TRUOC khi cat socket, broadcast players-update, chuyen host neu can.
// KHONG tru tien / KHONG tinh la roi tu y / KHONG kich hoat last-man: phong dang waiting, chua quay, chua co pot.
// Chi goi khi room.status==='waiting' va khong co game dang quay. Bot + host (luon ready) khong bao gio bi kick.
async function autoKickNotReadyPlayer(roomId, targetUserId, opts = {}){
  try{
    const {data: room} = await supabase.from('rooms').select('*').eq('id', roomId).single();
    // Giua 2 van DB de status='finished' (frontend chi emit room-status:waiting), van la luc cho san sang -> phai kick duoc.
    if(!room || (room.status !== 'waiting' && room.status !== 'finished')) return false;
    const game = activeGames.get(roomId);
    if((game && game.isDrawing) || room.status === 'playing' || room.status === 'counting') return false;
    const hostId = room.host_id || roomHosts.get(roomId);
    if(hostId && hostId === targetUserId) return false; // host luon ready
    if(isReservePlayer(roomId, targetUserId)) return false; // du bi dang cho van sau, khong auto-kick
    const {data: target} = await supabase.from('room_players').select('*').eq('room_id', roomId).eq('user_id', targetUserId).maybeSingle();
    if(!target || target.is_bot) return false;
    // Kiem tra lai ngay truoc khi kick: neu vua san sang / vua mo doi ve thi bo qua (tranh race voi toggle-ready / changing-ticket).
    const readyMap = roomReadyStates.get(roomId);
    if(readyMap && readyMap.get(targetUserId)) return false;
    if(_isActuallyChanging(roomId, targetUserId)) return false;
    const kickedName = target.username || 'Người chơi';
    await supabase.from('room_players').delete().eq('room_id', roomId).eq('user_id', targetUserId);
    if(roomReadyStates.has(roomId)) roomReadyStates.get(roomId).delete(targetUserId);
    _clearNotReadySince(roomId, targetUserId);
    _clearOfflineSince(roomId, targetUserId);
    if(roomChangingStates.has(roomId)) roomChangingStates.get(roomId).delete(targetUserId);
    const _reason = opts.reason || 'auto_not_ready';
    const _isOffline = !!opts.isOffline;
    console.log(`[AUTO-KICK] ${roomId} - auto kick ${targetUserId} (${kickedName}) vi ${_isOffline ? 'offline + ' : ''}khong san sang qua 30s`);
    io.to(roomId).emit('player-kicked', {roomId, userId: targetUserId, username: kickedName, kickedBy: 'system', reason: _reason, isOffline: _isOffline, message: _isOffline ? `${kickedName} đã bị mời ra khỏi phòng vì offline và không sẵn sàng quá ${Math.round(AUTO_KICK_NOT_READY_MS/1000)} giây` : `${kickedName} đã bị mời ra khỏi phòng vì không sẵn sàng quá ${Math.round(AUTO_KICK_NOT_READY_MS/1000)} giây`});
    try{ onWinLimitPlayerLeft(roomId, targetUserId); }catch(e){}
    try{
      const sids = connectedUserSockets.get(targetUserId);
      if(sids){ for(const sid of [...sids]){ const skt = io.sockets.sockets.get(sid); if(skt) skt.leave(roomId); } }
    }catch(e){}
    const {data: players} = await supabase.from('room_players').select('*').eq('room_id', roomId);
    io.to(roomId).emit('players-update', attachReady(roomId, players, hostId));
    await transferHostIfNeeded(roomId, targetUserId, 'host_auto_kicked');
    return true;
  }catch(e){ console.log('autoKickNotReadyPlayer error', e.message); return false; }
}
async function sweepAutoKickNotReady(){
  try{
    const now = Date.now();
    // QUET waiting + finished: giua 2 van DB la 'finished', frontend chi emit room-status:waiting.
    // QUET THEO DB + SOCKET THAT: nguoi vao phong truoc khi deploy / restart, hoac vao lai bang register-socket
    // ma khong qua join-room, se khong co moc dem trong RAM -> sweep tu gieo moc (kick sau 30s, khong kick ngay).
    const {data: rooms} = await supabase.from('rooms').select('id,status,host_id').in('status', ['waiting','finished']);
    for(const room of (rooms || [])){
      const roomId = room.id;
      const game = activeGames.get(roomId);
      if(game && game.isDrawing) continue;
      // Socket that dang trong phong = nguon that cho online/offline. reconnectingPlayers KHONG dung duoc
      // vi khi giu ghe (waiting/finished) no bi xoa ngay, lam nguoi offline trong giong nhu online.
      let presentIds = new Set();
      try{
        const socks = await io.in(roomId).fetchSockets();
        for(const s of socks){ if(s.data && s.data.userId) presentIds.add(s.data.userId); }
      }catch(e){}
      const {data: players} = await supabase.from('room_players').select('user_id,username,is_bot').eq('room_id', roomId);
      const hostId = room.host_id || roomHosts.get(roomId);
      const readyMap = roomReadyStates.get(roomId);
      for(const pl of (players || [])){
        if(!pl || pl.is_bot) continue;
        if(hostId && hostId === pl.user_id) continue; // host luon ready
        if(isReservePlayer(roomId, pl.user_id)){ _clearNotReadySince(roomId, pl.user_id); _clearOfflineSince(roomId, pl.user_id); continue; } // du bi cho van sau, khong auto-kick
        if(readyMap && readyMap.get(pl.user_id)){ _clearNotReadySince(roomId, pl.user_id); _clearOfflineSince(roomId, pl.user_id); continue; }
        if(_isActuallyChanging(roomId, pl.user_id)) continue; // dang doi ve that -> tam dung, khong gieo moc
        const isOffline = !presentIds.has(pl.user_id);
        if(isOffline){
          // OFFLINE + CHUA SAN SANG: gieo moc offline rieng, du 30s offline thi kick.
          // Nguoi vua rot mang cung duoc 30s de reconnect (dem tu lan quet dau tien thay offline).
          // Offline nhung DA san sang thi GIU GHE (ho co the vao lai), chi kick khi kem chua san sang.
          const offMap = roomOfflineSince.get(roomId);
          const offSince = offMap ? offMap.get(pl.user_id) : null;
          if(!offSince){
            _getRoomMap(roomOfflineSince, roomId).set(pl.user_id, now);
            console.log(`[AUTO-KICK] ${roomId} - gieo moc OFFLINE cho ${pl.user_id} (${pl.username||''}) chua san sang, se kick sau 30s offline neu khong vao lai`);
            continue;
          }
          if(now - offSince < AUTO_KICK_NOT_READY_MS) continue;
          const ok = await autoKickNotReadyPlayer(roomId, pl.user_id, {reason: 'auto_offline_not_ready', isOffline: true});
          if(!ok){
            const {data: still} = await supabase.from('room_players').select('id').eq('room_id', roomId).eq('user_id', pl.user_id).maybeSingle();
            if(!still){ _clearOfflineSince(roomId, pl.user_id); _clearNotReadySince(roomId, pl.user_id); }
          }
          continue;
        }
        // ONLINE + CHUA SAN SANG: dung moc not-ready nhu cu.
        _clearOfflineSince(roomId, pl.user_id);
        const sinceMap = roomNotReadySince.get(roomId);
        const since = sinceMap ? sinceMap.get(pl.user_id) : null;
        if(!since){
          _markNotReadySince(roomId, pl.user_id);
          console.log(`[AUTO-KICK] ${roomId} - gieo moc cho ${pl.user_id} (${pl.username||''}) chua san sang, se kick sau 30s neu khong doi ve / khong san sang`);
          continue;
        }
        if(now - since < AUTO_KICK_NOT_READY_MS) continue;
        const ok = await autoKickNotReadyPlayer(roomId, pl.user_id);
        if(!ok){
          const {data: still} = await supabase.from('room_players').select('id').eq('room_id', roomId).eq('user_id', pl.user_id).maybeSingle();
          if(!still) _clearNotReadySince(roomId, pl.user_id);
        }
      }
      // Don moc cua nguoi da roi phong (khong con trong DB) de map khong phi to dan.
      const alive = new Set((players||[]).map(x=>x.user_id));
      for(const mp of [roomNotReadySince, roomOfflineSince]){
        const m2 = mp.get(roomId);
        if(m2){ for(const uid of [...m2.keys()]) if(!alive.has(uid)) m2.delete(uid); }
      }
    }
  }catch(e){ console.log('[AUTO-KICK-SWEEP] error', e.message); }
}
// Quet moi 10s de kick dung hen ~30s (khong doi toi cleanup 60s). Khong dung setInterval rieng cho tung nguoi choi.
setInterval(()=>{ sweepAutoKickNotReady().catch(e=>console.log('[AUTO-KICK-SWEEP] error', e.message)); }, 10 * 1000);
// Chuyen host: chi goi khi host cu da roi that / bi kick / mat mang qua han.
// Khong doi khi host chi tam roi (keepSeat) - truong hop do da return som truoc khi goi ham nay.
async function transferHostIfNeeded(roomId, leavingUserId, reason){
  try{
    if(!roomId || !leavingUserId) return null;
    const { data: room } = await supabase.from('rooms').select('*').eq('id', roomId).single();
    if(!room) return null;
    const curHost = room.host_id || roomHosts.get(roomId);
    if(curHost && curHost !== leavingUserId) return curHost; // host khong phai nguoi roi -> giu nguyen
    const { data: players } = await supabase.from('room_players').select('*').eq('room_id', roomId).order('created_at', {ascending:true});
    const real = (players || []).filter(p=>!p.is_bot);
    if(!real.length) return null; // phong het nguoi that -> de logic xoa phong lo
    const newHost = real.find(p=> !isReservePlayer(roomId, p.user_id)) || real[0]; // uu tien nguoi dang choi, du bi chi lam host khi khong con ai khac
    if(newHost.user_id === leavingUserId) return null;
    await supabase.from('rooms').update({host_id: newHost.user_id}).eq('id', roomId);
    roomHosts.set(roomId, newHost.user_id);
    if(roomReadyStates.has(roomId)){
      const m = roomReadyStates.get(roomId);
      m.delete(leavingUserId);
      m.set(newHost.user_id, true);
    }
    const newName = newHost.username || 'Người chơi';
    io.to(roomId).emit('host-changed', { roomId, oldHostId: leavingUserId, newHostId: newHost.user_id, newHostUsername: newName, reason: reason || 'host_left',
      message: `👑 ${newName} đã trở thành chủ phòng!` });
    io.to(roomId).emit('toast', { message: `👑 ${newName} đã trở thành chủ phòng!`, type: 'info' });
    await broadcastPlayersWithReady(roomId);
    console.log(`[HOST TRANSFER] ${roomId} - ${leavingUserId} -> ${newHost.user_id} (${reason||'host_left'})`);
    return newHost.user_id;
  }catch(e){ console.log('transferHostIfNeeded error', e.message); return null; }
}
// ===== LAST MAN STANDING (chi khi tu y roi phong) =====
// Khi chi con 1 nguoi that trong phong + van dang quay -> nguoi do thang luon, khong bat cho bingo.
// CHI goi tu leave-room (nguoi choi bam Roi phong = leaveRoom()).
// Mat ket noi KHONG tinh la thua -> khong goi o day (nguoi mat mang van duoc reconnect / xu ly rieng theo duong disconnect).
async function settleLastManStanding(roomId, game, remainingPlayers){
  try{
    if(!game || !roomId) return false;
    if(String(roomId).startsWith('SOLO-')) return false; // Solo: 1 nguoi that + bot, khong ap dung last-man
    if(activeGames.get(roomId) !== game){ console.log(`[LAST-MAN SKIP] ${roomId} - game khong con trong activeGames (da ket thuc / da settle)`); return false; }
    if(!game.isDrawing){ console.log(`[LAST-MAN SKIP] ${roomId} - isDrawing=false (da co nguoi bingo, dang cho win-pending)`); return false; }
    if(!game.roomData || game.roomData.status === 'finished'){ console.log(`[LAST-MAN SKIP] ${roomId} - roomData.status=${game.roomData?.status}`); return false; }
    const stillInRoom = filterPlayingRealPlayers(roomId, remainingPlayers); // du bi khong tinh la nguoi con lai trong van
    if(stillInRoom.length !== 1){ console.log(`[LAST-MAN SKIP] ${roomId} - stillInRoom=${stillInRoom.length}, can 1 moi xu thang`); return false; }
            console.log(`Only 1 player left in room ${roomId}, auto win for ${stillInRoom[0].user_id}`);
            clearInterval(game.interval);
            if(game.timeout){ clearTimeout(game.timeout); game.timeout = null; }
            if(game.syncCheckInterval){ clearInterval(game.syncCheckInterval); game.syncCheckInterval = null; }
            game.isDrawing = false;
            activeGames.delete(roomId);
            const bet = game.roomData.bet_amount;
            const feePercent = game.roomData.fee_percent;
            const _origRealLast = game.originalPlayers ? game.originalPlayers.filter(x=>!x.is_bot) : [];
            const _totalTicketsLast = _origRealLast.length>0 ? getTotalTicketsForPlayers(_origRealLast) : (remainingPlayers.length + 1 + (game.forfeitedPlayers ? game.forfeitedPlayers.length : 0));
            const originalCount = _totalTicketsLast;
            const totalPot = _totalTicketsLast * bet;
            const _winnerTicketsLast = stillInRoom[0] ? getTicketCountForPlayer(stillInRoom[0]) : 1;
            const losersCountLast = Math.max(_totalTicketsLast - _winnerTicketsLast, 0);
            const losersPotLast = losersCountLast * bet;
            const fee = Math.floor(losersPotLast * feePercent / 100);
            const winAmount = losersPotLast - fee;
            const winner = stillInRoom[0];
            // UPDATED per new spec: demo win -> losers only lose demo (if have)
            if(winner.is_demo){
              for(const pl of game.originalPlayers){
                if(pl.user_id && pl.user_id !== winner.user_id){
                  const alreadyDeducted = game.forfeitedPlayers && game.forfeitedPlayers.some(fp => fp.user_id === pl.user_id);
                  if(!alreadyDeducted){
                    const prof = await getProfileById(pl.user_id);
                    if(prof){
                      const demoBal = prof.demo_balance || 0;
                      if(demoBal > 0){
                        const _cntLM = getTicketCountForPlayer(pl);
                        const deduct = Math.min(demoBal, bet * _cntLM);
                        await supabase.from('profiles').update({demo_balance: Math.max(0, demoBal-deduct)}).eq('id',pl.user_id);
                        await supabase.from('transactions').insert([{user_id: pl.user_id, type:'forfeit_demo', amount: -deduct, room_id: roomId, description: `Thua demo (${_cntLM} vé - last man)`}]);
                      } else {
                        // FIX: không trừ và không tính wager khi winner demo và loser không có demo
                      }
                    }
                  }
                }
              }
            } else {
              for(const pl of game.originalPlayers){
                if(pl.user_id && pl.user_id !== winner.user_id){
                  const alreadyDeducted = game.forfeitedPlayers && game.forfeitedPlayers.some(fp => fp.user_id === pl.user_id);
                  if(!alreadyDeducted){
                    const prof = await getProfileById(pl.user_id);
                    if(prof){
                      const _cntLM2 = getTicketCountForPlayer(pl);
                      const _amtLM2 = _cntLM2 * bet;
                      if(pl.is_demo){
                        await supabase.from('profiles').update({demo_balance: Math.max(0, (prof.demo_balance||0)-_amtLM2)}).eq('id',pl.user_id);
                      } else {
                        await supabase.from('profiles').update({balance: (prof.balance||0)-_amtLM2, total_wagered: (prof.total_wagered||0)+_amtLM2}).eq('id',pl.user_id);
                      }
                      await supabase.from('transactions').insert([{user_id: pl.user_id, type:'forfeit', amount: -_amtLM2, room_id: roomId, description: `Thua ${_amtLM2} (${_cntLM2} vé - last man)`}]);
                    }
                  }
                }
              }
            }
            const winnerProf = await getProfileById(winner.user_id);
            if(winnerProf){
              if(winner.is_demo){
                await supabase.from('profiles').update({demo_balance: (winnerProf.demo_balance||0)+winAmount}).eq('id',winner.user_id); // FIX demo không tính wager
                await supabase.from('transactions').insert([{user_id: winner.user_id, type:'win_demo', amount: winAmount, room_id:roomId, description: 'Thắng demo last man - người thua chỉ mất demo nếu có'}]);
              } else {
                await supabase.from('profiles').update({balance: (winnerProf.balance||0)+winAmount, total_wagered: (winnerProf.total_wagered||0)+bet*_winnerTicketsLast}).eq('id',winner.user_id);
                await supabase.from('transactions').insert([{user_id: winner.user_id, type:'win', amount: winAmount, room_id:roomId}]);
              }
            }
            // WIN-LIMIT AM THAM: nguoi thang last-man cung tinh 1 van thang (nhu bingo)
            try{ applyBingoWinToLimit(roomId, [winner.user_id], (game.originalPlayers||[]).filter(x=>!x.is_bot).map(x=>x.user_id)); }catch(e){}
            await supabase.from('rooms').update({status:'finished', winner_id: winner.user_id}).eq('id',roomId);
            promoteReservePlayers(roomId, 'last_man_standing');
            roomReadyStates.delete(roomId);
            broadcastPlayersWithReady(roomId);
            io.to(roomId).emit('game-won', {winner: winner, winners: [winner], winAmount, share: winAmount, sharePerTicket: winAmount, fee, totalPot, totalTickets: originalCount, winningTicketCount: _winnerTicketsLast, reason:'last_man_standing', leftCount: originalCount -1, forfeitedAmount: game.forfeitedAmount || 0});
            io.to(roomId).emit('toast', {message: `Người chơi cuối cùng ${winner.username || 'Bạn'} thắng ${winAmount.toLocaleString()} xu vì mọi người đã rời phòng!`, type:'success'});
            // DELAY: truoc day truong hop nay KHONG gui can-restart nen client ket _canRestart=false.
            // Gui sau 10.5s nhu cac truong hop thang khac.
            setTimeout(()=>{
              io.to(roomId).emit('game-finished-can-restart', {roomId: roomId, canRestart: true, message: 'Ván kết thúc, có thể bắt đầu lại'});
              io.to(roomId).emit('room-status', {status:'waiting'});
            }, WINNER_ANNOUNCE_MS);
    return true;
  }catch(e){ console.log('settleLastManStanding error', e.message); return false; }
}
// ===== LAST-MAN KHI DANG DEM NGUOC (counting): game chua tao trong activeGames =====
// Luu y: luc nay chua ai bi tru tien luc start, nen pot chi = tien forfeit cua nguoi vua roi tu y.
// Nguoi roi tu y da bi tru _leaveTotal o leave-room, nguoi o lai nhan _leaveTotal - phi.
async function settleCountingLastManStanding(roomId, winnerRow, forfeitedTotal, betAmount, feePercent){
  try{
    if(!roomId || !winnerRow || !betAmount || !(forfeitedTotal>0)) return false;
    if(String(roomId).startsWith('SOLO-')) return false;
    const {data: roomRow} = await supabase.from('rooms').select('*').eq('id', roomId).single().catch(()=>({data:null}));
    if(!roomRow || roomRow.status!=='counting') return false;
    const fee = Math.floor(forfeitedTotal * (feePercent||0) / 100);
    const winAmount = Math.max(0, forfeitedTotal - fee);
    const winner = winnerRow;
    const winnerProf = await getProfileById(winner.user_id);
    if(winnerProf){
      if(winner.is_demo){
        await supabase.from('profiles').update({demo_balance: (winnerProf.demo_balance||0)+winAmount}).eq('id', winner.user_id);
        await supabase.from('transactions').insert([{user_id: winner.user_id, type:'win_demo', amount: winAmount, room_id: roomId, description: 'Thắng demo last man (counting) - người rời phòng bị xử thua'}]);
      } else {
        const _winnerTickets = getTicketCountForPlayer(winner);
        await supabase.from('profiles').update({balance: (winnerProf.balance||0)+winAmount, total_wagered: (winnerProf.total_wagered||0)+betAmount*_winnerTickets}).eq('id', winner.user_id);
        await supabase.from('transactions').insert([{user_id: winner.user_id, type:'win', amount: winAmount, room_id: roomId, description: 'Thắng last man (counting) - người rời phòng bị xử thua'}]);
      }
    }
    try{ applyBingoWinToLimit(roomId, [winner.user_id], [winner.user_id]); }catch(e){}
    await supabase.from('rooms').update({status:'finished', winner_id: winner.user_id}).eq('id', roomId);
    promoteReservePlayers(roomId, 'last_man_standing_counting');
    roomReadyStates.delete(roomId);
    broadcastPlayersWithReady(roomId);
    const _winnerTickets2 = getTicketCountForPlayer(winner);
    const _leaverTicketsCounting = betAmount>0 ? Math.round(forfeitedTotal / betAmount) : 1;
    io.to(roomId).emit('game-won', {winner: winner, winners: [winner], winAmount, share: winAmount, sharePerTicket: winAmount, fee, totalPot: forfeitedTotal, totalTickets: _winnerTickets2 + _leaverTicketsCounting, winningTicketCount: _winnerTickets2, reason:'last_man_standing', leftCount: 1, forfeitedAmount: forfeitedTotal});
    io.to(roomId).emit('toast', {message: `Người chơi cuối cùng ${winner.username || 'Bạn'} thắng ${winAmount.toLocaleString()} xu vì mọi người đã rời phòng!`, type:'success'});
    setTimeout(()=>{
      io.to(roomId).emit('game-finished-can-restart', {roomId: roomId, canRestart: true, message: 'Ván kết thúc, có thể bắt đầu lại'});
      io.to(roomId).emit('room-status', {status:'waiting'});
    }, WINNER_ANNOUNCE_MS);
    return true;
  }catch(e){ console.log('settleCountingLastManStanding error', e.message); return false; }
}
// Doi cuoc: chi chu phong, chi khi waiting. Dung chung cho socket + REST.
async function changeRoomBet(roomId, userId, newBet){
  if(!roomId || !userId) return { ok: false, error: 'Thiếu thông tin phòng / người chơi' };
  const bet = Number(newBet);
  if(!Number.isInteger(bet) || bet < 0 || bet > 10000000) return { ok: false, error: 'Tiền cược phải là số nguyên từ 0 đến 10.000.000' };
  const { data: room } = await supabase.from('rooms').select('*').eq('id', roomId).single();
  if(!room) return { ok: false, error: 'Phòng không tồn tại' };
  const hostId = room.host_id || roomHosts.get(roomId);
  if(hostId && hostId !== userId) return { ok: false, error: 'Chỉ chủ phòng mới được đổi tiền cược' };
  // FIX: sau khi van ket thuc, DB van giu status='finished' (chi client nhan room-status waiting qua socket).
  // 'finished' = game da xong, khong con game dang chay -> cho doi cuoc nhu 'waiting'.
  if(room.status !== 'waiting' && room.status !== 'finished') return { ok: false, error: `Chỉ đổi cược khi phòng đang chờ. Phòng đang ở trạng thái: ${room.status}` };
  const game = activeGames.get(roomId);
  if(game && game.isDrawing) return { ok: false, error: 'Phòng đang quay, không thể đổi cược' };
  const { data: players } = await supabase.from('room_players').select('*').eq('room_id', roomId);
  const roomIsDemo = getRoomIsDemo(players, hostId);
  const oldBet = room.bet_amount || 0;
  if(bet === oldBet) return { ok: false, error: 'Tiền cược mới giống cược cũ' };
  // Chu phong phai du so du cho muc cuoc moi, theo dung mode phong
  if(bet > 0){
    const hostProf = await getProfileById(userId);
    const hostBal = roomIsDemo ? (hostProf?.demo_balance || 0) : (hostProf?.balance || 0);
    if(hostBal < bet) return { ok: false, error: roomIsDemo
      ? `Bạn chỉ có ${hostBal.toLocaleString()} demo, không đủ đặt cược ${bet.toLocaleString()} demo`
      : `Bạn chỉ có ${hostBal.toLocaleString()} xu thật, không đủ đặt cược ${bet.toLocaleString()} xu thật` };
  }
  // Dong bo DB ve 'waiting' (room-info da emit waiting) de lan sau khong bi ket o 'finished' nua
  const { error } = await supabase.from('rooms').update({ bet_amount: bet, status: 'waiting' }).eq('id', roomId);
  if(error) return { ok: false, error: error.message };
  // Cuoc doi => tat ca phai xac nhan lai tu dau
  roomReadyStates.set(roomId, new Map());
  const lacking = [];
  for(const p of (players || []).filter(x => !x.is_bot)){
    const prof = await getProfileById(p.user_id);
    const bal = roomIsDemo ? (prof?.demo_balance || 0) : (prof?.balance || 0);
    if(bet > 0 && bal < bet) lacking.push({ userId: p.user_id, username: p.username, balance: bal, needed: bet });
  }
  const withReady = attachReady(roomId, players, hostId);
  io.to(roomId).emit('bet-changed', { roomId, betAmount: bet, oldBetAmount: oldBet, changedBy: userId,
    isDemoRoom: roomIsDemo, playersNeedTopup: lacking,
    message: `Chủ phòng đã đổi cược ${oldBet.toLocaleString()} → ${bet.toLocaleString()} xu ${roomIsDemo ? '(demo)' : ''}` });
  io.to(roomId).emit('players-update', withReady);
  io.to(roomId).emit('room-info', { ...room, bet_amount: bet, status: 'waiting', hostId, host_id: hostId });
  io.to(roomId).emit('toast', { message: `💰 Chủ phòng đã đổi tiền cược: ${oldBet.toLocaleString()} → ${bet.toLocaleString()} xu ${roomIsDemo ? '(demo)' : ''}. Mọi người cần bấm Sẵn sàng lại!`, type: 'info' });
  for(const p of withReady) io.to(roomId).emit('ticket-ready-update', { roomId, userId: p.user_id, username: p.username, isReady: p.isReady, isHost: p.isHost, showBadge: p.readyBadge, badgeText: p.readyBadgeText });
  return { ok: true, betAmount: bet, oldBetAmount: oldBet, isDemoRoom: roomIsDemo, playersNeedTopup: lacking };
}
// REST: POST /api/rooms/:roomId/bet { userId, betAmount } - chi chu phong, chi khi waiting
app.post('/api/rooms/:roomId/bet', async (req, res) => {
  const r = await changeRoomBet(req.params.roomId, req.body.userId || req.body.hostId, req.body.betAmount);
  if(!r.ok) return res.status(400).json({ ok: false, error: r.error });
  res.json({ ok: true, ...r });
});

const RECONNECT_GRACE_MS = 60000; // 60s / lan - app bi kill mo lai thuong mat >60s
const MAX_RECONNECT_ATTEMPTS = 5; // tong 5x60s = 5 phut cho vao lai

function getReconnectKey(roomId, userId){ return `${roomId}:${userId}`; }

async function finalizeForfeitAndKick(roomId, userId, username){
  try{
    // Nguoi da online lai (con socket song trong phong) thi KHONG kick, du timer grace cu con sot.
    if(_isUserPresentInRoom(roomId, userId)){
      console.log(`[RECONNECT FINAL SKIP] ${roomId} - ${userId} dang online trong phong, khong kick`);
      reconnectingPlayers.delete(getReconnectKey(roomId, userId));
      return;
    }
    const game = activeGames.get(roomId);
    const {data: roomNow} = await supabase.from('rooms').select('*').eq('id', roomId).single().catch(()=>({data:null}));
    const isSoloRoomFinal = roomId.startsWith('SOLO-');
    
    if(roomNow && roomNow.status==='finished' && roomNow.winner_id===userId){
      console.log(`[RECONNECT FINAL] ${roomId} - ${userId} is WINNER while offline, NOT kicking`);
      reconnectingPlayers.delete(getReconnectKey(roomId, userId));
      io.to(roomId).emit('player-reconnected', {userId, username: username || 'Người chơi', roomId, message: `🏆 ${username||'Người chơi'} đã thắng khi đang offline!`});
      return;
    }
    if(game && game.pendingWin){
      const winners = game.pendingWin.winners || [];
      const isWinner = winners.some(w=> (w.player && w.player.user_id===userId) || w.user_id===userId);
      if(isWinner){
        console.log(`[RECONNECT FINAL] ${roomId} - ${userId} is PENDING WINNER, delaying`);
        const key = getReconnectKey(roomId, userId);
        const entry = reconnectingPlayers.get(key);
        if(entry){
          entry.attempt = Math.max(0, entry.attempt -1);
          scheduleReconnectCheck(roomId, userId, username);
          return;
        }
      }
    }
    // FIX: Khong dang quay (waiting/finished) thi KHONG kick, KHONG xoa ve.
    // Nguoi choi chi tam mat mang / doi van sau, giu nguyen seat de vao lai dung ve cu.
    if(!game || (roomNow && roomNow.status !== 'playing' && roomNow.status !== 'counting' && !game.isDrawing)){
      console.log(`[RECONNECT KEEP-SEAT] ${roomId} - ${userId} mat mang khi khong quay (status=${roomNow?.status}), GIU VE, khong kick`);
      reconnectingPlayers.delete(getReconnectKey(roomId, userId));
      return;
    }

    // DU BI rot mang qua grace: chi xoa khoi phong, khong forfeit / khong dong vao game dang quay.
    if(isReservePlayer(roomId, userId)){
      console.log(`[RESERVE FINAL] ${roomId} - reserve ${userId} offline qua grace, xoa khoi phong (khong mat cuoc)`);
      reconnectingPlayers.delete(getReconnectKey(roomId, userId));
      removeReservePlayer(roomId, userId);
      await supabase.from('room_players').delete().eq('room_id', roomId).eq('user_id', userId);
      const {data: _remainReserve} = await supabase.from('room_players').select('*').eq('room_id', roomId);
      io.to(roomId).emit('player-left', {userId, username: username || 'Người chơi', roomId, wasPlaying: false, isReserve: true, forfeited: 0, reason:'reserve_disconnected_no_penalty', intentional: false});
      io.to(roomId).emit('players-update', attachReady(roomId, _remainReserve||[], roomHosts.get(roomId)));
      io.to(roomId).emit('toast', {message: `📡 ${username||'Người chơi'} (dự bị) mất kết nối quá lâu, đã rời phòng.`, type:'warning'});
      return;
    }

    if(isSoloRoomFinal){
      console.log(`[RECONNECT FINAL SOLO] ${roomId} - SOLO timeout, NOT forfeiting`);
      reconnectingPlayers.delete(getReconnectKey(roomId, userId));
      if(game && game.isPausedForReconnect){
        io.to(roomId).emit('game-paused-reconnect', {
          roomId, userId, username: username || 'Người chơi', isSolo: true,
          reason: 'solo_timeout_no_forfeit',
          message: `⏸️ Solo vẫn tạm dừng, quay lại bất cứ lúc nào, không mất tiền.`
        });
        return;
      }
      // FIX SOLO: giu ve, khong delete - nguoi choi solo quay lai bat cu luc nao cung dung ve cu
      io.to(roomId).emit('player-reconnect-failed', {userId, username: username || 'Người chơi', roomId, attempts: MAX_RECONNECT_ATTEMPTS, isSolo: true});
      return;
    }

    const betAmount = game ? game.roomData?.bet_amount : (roomNow ? roomNow.bet_amount : null);
    const _forfeitPlayerRow = game && game.originalPlayers ? game.originalPlayers.find(pl=>pl.user_id===userId) : null;
    const _forfeitTicketCount = _forfeitPlayerRow ? getTicketCountForPlayer(_forfeitPlayerRow) : 1;
    // ROT MANG = KHONG XU THUA: chi roi phong tu y bang nut Roi phong (leave-room intentional) moi bi tru tien.
    // Nguoi mat mang qua het grace chi bi xoa khoi phong, KHONG tru balance / demo, KHONG ghi transaction forfeit,
    // KHONG dua vao forfeitedPlayers (de pot van sau khong tinh tien cua ho), KHONG kich hoat last-man cho nguoi con lai.
    const _forfeitTotal = 0;
    console.log(`[RECONNECT FINAL] ${roomId} - ${userId} failed ${MAX_RECONNECT_ATTEMPTS} attempts, removed WITHOUT penalty (rot mang, khong xu thua)`);
    reconnectingPlayers.delete(getReconnectKey(roomId, userId));

    try{ onWinLimitPlayerLeft(roomId, userId); }catch(e){}
    await supabase.from('room_players').delete().eq('room_id', roomId).eq('user_id', userId);
    io.to(roomId).emit('player-left', {userId, username: username || 'Người chơi', roomId, wasPlaying: !!(game && game.roomData && (game.roomData.status==='playing'||game.roomData.status==='counting')), forfeited: 0, betPerTicket: betAmount||0, ticketCount: _forfeitTicketCount||1, reason:'disconnected_no_penalty', intentional: false});
    const {data: remainingPlayers} = await supabase.from('room_players').select('*').eq('room_id', roomId);
    io.to(roomId).emit('players-update', attachReady(roomId, remainingPlayers||[], roomHosts.get(roomId)));
      // Host mat mang qua han -> chuyen host cho nguoi con lai (neu host la nguoi bi da)
      await transferHostIfNeeded(roomId, userId, 'host_disconnected');

    if(game){
      try{
        game.players = excludeReserveFromGamePlayers(roomId, remainingPlayers || []); // du bi khong vao game.players
        // Rot mang khong tinh tien -> loai khoi originalPlayers de pot van sau chi tinh nguoi con lai + nguoi roi tu y (forfeited)
        if(game.originalPlayers) game.originalPlayers = game.originalPlayers.filter(pl=>pl.user_id!==userId);
        if(game.clientAcks && game.clientAcks.has(userId)) game.clientAcks.delete(userId);
        const stillReal = filterPlayingRealPlayers(roomId, remainingPlayers).length; // chi dem nguoi dang choi, khong dem du bi
        if(stillReal===0){
          game.expectedAcks = 0;
          if(game.clientAcks) game.clientAcks.clear();
          game.waitingForAcks = false;
          io.to(roomId).emit('sync-complete', {roomId, reason:'no_real_players', got:0, expected:0});
          io.to(roomId).emit('sync-waiting', {roomId, got:0, expected:0, need:0});
          io.to(roomId).emit('game-ended', {reason:'all_disconnected', message:'Tất cả người chơi đã mất kết nối'});
          // Con nguoi DU BI trong phong: van coi nhu ket thuc, thang du bi len nguoi thuong + ve waiting
          // de ho o lai cho van sau, khong ket o trang thai playing.
          if(getReserveUserIds(roomId).length>0){
            if(game.timeout){ clearTimeout(game.timeout); game.timeout = null; }
            if(game.syncCheckInterval){ clearInterval(game.syncCheckInterval); game.syncCheckInterval = null; }
            game.isDrawing = false;
            activeGames.delete(roomId);
            promoteReservePlayers(roomId, 'all_playing_disconnected');
            roomReadyStates.delete(roomId);
            await supabase.from('rooms').update({status:'waiting', winner_id:null}).eq('id', roomId);
            io.to(roomId).emit('room-status', {status:'waiting'});
            broadcastPlayersWithReady(roomId);
          }
        } else {
          game.expectedAcks = Math.max(1, stillReal);
          io.to(roomId).emit('sync-waiting', {roomId, drawIndex: game.currentDrawIndex, got: game.clientAcks?game.clientAcks.size:0, expected: game.expectedAcks, need: Math.max(0, game.expectedAcks - (game.clientAcks?game.clientAcks.size:0))});
          if(game.waitingForAcks && game.clientAcks && game.clientAcks.size >= game.expectedAcks){
            io.to(roomId).emit('sync-complete', {roomId, got: game.clientAcks.size, expected: game.expectedAcks, reason:'player_left_enough'});
          }
        }
        if(!remainingPlayers || remainingPlayers.length===0){
          await supabase.from('rooms').delete().eq('id', roomId);
          activeGames.delete(roomId);
        }
      }catch(e){ console.log('final kick sync error', e.message); }
    } else {
      if(!remainingPlayers || remainingPlayers.length===0){
        await supabase.from('rooms').delete().eq('id', roomId);
        activeGames.delete(roomId);
      }
    }

    io.to(roomId).emit('player-reconnect-failed', {userId, username: username || 'Người chơi', roomId, attempts: MAX_RECONNECT_ATTEMPTS, reason: 'disconnected_no_penalty', message: `${username||'Người chơi'} mất kết nối quá ${MAX_RECONNECT_ATTEMPTS} lần, đã rời phòng (không mất cược).`});
    io.to(roomId).emit('toast', {message: `📡 ${username||'Người chơi'} mất kết nối ${MAX_RECONNECT_ATTEMPTS} lần, đã rời phòng (không mất cược).`, type:'warning'});
  }catch(e){ console.log('finalizeForfeitAndKick error', e.message); }
}

function scheduleReconnectCheck(roomId, userId, username){
  const key = getReconnectKey(roomId, userId);
  const entry = reconnectingPlayers.get(key);
  if(!entry) return;
  if(entry.timer) clearTimeout(entry.timer);
  if(entry.attempt >= MAX_RECONNECT_ATTEMPTS){
    finalizeForfeitAndKick(roomId, userId, username);
    return;
  }
  entry.timer = setTimeout(async ()=>{
    const still = reconnectingPlayers.get(key);
    if(!still) return;
    if(_isUserPresentInRoom(roomId, userId)){
      console.log(`[RECONNECT] ${roomId} - ${userId} da online lai, dung dem grace`);
      reconnectingPlayers.delete(key);
      return;
    }
    console.log(`[RECONNECT] ${roomId} - ${userId} attempt ${still.attempt}/${MAX_RECONNECT_ATTEMPTS} timed out`);
    still.attempt += 1;
    if(still.attempt > MAX_RECONNECT_ATTEMPTS){
      finalizeForfeitAndKick(roomId, userId, username);
    } else {
      io.to(roomId).emit('player-reconnecting', {
        userId,
        username: username || still.username || 'Người chơi',
        roomId,
        attempt: still.attempt,
        maxAttempts: MAX_RECONNECT_ATTEMPTS,
        message: `📡 ${username||'Người chơi'} mất kết nối, đang thử lại ${still.attempt}/${MAX_RECONNECT_ATTEMPTS}...`
      });
      io.to(roomId).emit('toast', {message: `📡 ${username||'Người chơi'} mất kết nối, thử lại ${still.attempt}/${MAX_RECONNECT_ATTEMPTS} (${RECONNECT_GRACE_MS/1000}s)...`, type:'warning'});
      scheduleReconnectCheck(roomId, userId, username);
    }
  }, RECONNECT_GRACE_MS);
}


io.on('connection', (socket)=>{
  console.log('socket connected', socket.id, socket.recovered ? '(recovered)' : '');
  // FIX 3: Socket.IO connectionStateRecovery - neu socket duoc recover (mang chap chon <2 phut) thi
  // server khong can doi join-room moi. Clear ngay reconnecting state va bao ca phong la da ket noi lai,
  // neu khong client bi ket o trang thai "mat ket noi" du da online lai.
  try{
    if(socket.recovered && socket.data && socket.data.userId && socket.data.roomId){
      const _rk = getReconnectKey(socket.data.roomId, socket.data.userId);
      const _rec = reconnectingPlayers.get(_rk);
      if(_rec){
        if(_rec.timer) clearTimeout(_rec.timer);
        reconnectingPlayers.delete(_rk);
      }
      const _pt = pendingDisconnectTimers.get(_rk);
      if(_pt){ clearTimeout(_pt); pendingDisconnectTimers.delete(_rk); }
      // Re-register socket vao connectedUserSockets (recovery giu socket.id cu, nhung dam bao co mat)
      if(!connectedUserSockets.has(socket.data.userId)) connectedUserSockets.set(socket.data.userId, new Set());
      connectedUserSockets.get(socket.data.userId).add(socket.id);
      io.to(socket.data.roomId).emit('player-reconnected', {userId: socket.data.userId, username: _rec ? _rec.username : 'Người chơi', roomId: socket.data.roomId});
    }
  }catch(e){ console.log('recovered cleanup error', e.message); }
  // FIX 3: Heartbeat tu client (20s) - giu NAT / mobile radio alive, khong broadcast.
  socket.on('heartbeat', (d)=>{ try{
    if(d && d.userId) socket.data.userId = d.userId;
    if(d && d.roomId) socket.data.roomId = d.roomId;
    // Con heartbeat = con online -> huy debounce disconnect dang cho (tranh danh dau mat ket noi oan)
    if(socket.data.userId && socket.data.roomId){
      const _rkHb = getReconnectKey(socket.data.roomId, socket.data.userId);
      const _ptHb = pendingDisconnectTimers.get(_rkHb);
      if(_ptHb){ clearTimeout(_ptHb); pendingDisconnectTimers.delete(_rkHb); }
    }
  }catch(e){} });

  socket.on('join-room', async ({roomId, userId, password, ticket, ticketColor, tickets, isDemo, isRejoin})=>{
    const {data: room} = await supabase.from('rooms').select('*').eq('id',roomId).single();
    if(!room) return socket.emit('error','Phòng không tồn tại');

    const reconnectKey = getReconnectKey(roomId, userId);
    // FIX 3: Rejoin trong cua so debounce 4s -> huy timer disconnect cho, khong bao ca phong la mat ket noi.
    try{ const _ptJ = pendingDisconnectTimers.get(reconnectKey); if(_ptJ){ clearTimeout(_ptJ); pendingDisconnectTimers.delete(reconnectKey); } }catch(e){}
    const isReconnecting = reconnectingPlayers.has(reconnectKey);
    let isRejoinAfterDisconnect = false;
    let isExistingPlayer = false;
    let isReserveJoin = false; // nguoi moi vao luc dang quay/dem nguoc -> du bi cho van sau

    // Kiểm tra user đã có trong phòng chưa (để cho phép rejoin khi sập nguồn/đóng nhầm app)
    const {data: checkExisting} = await supabase.from('room_players').select('id').eq('room_id', roomId).eq('user_id', userId).maybeSingle();
    if(checkExisting) isExistingPlayer = true;

    if(isReconnecting){
      console.log(`[RECONNECT] ${roomId} - ${userId} is reconnecting via grace period, allowing join during playing`);
      const recEntry = reconnectingPlayers.get(reconnectKey);
      if(recEntry && recEntry.timer) clearTimeout(recEntry.timer);
      reconnectingPlayers.delete(reconnectKey);
      isRejoinAfterDisconnect = true;
    } else {
      const existingGame = activeGames.get(roomId);
      const isRoomPlaying = (room.status === 'playing' || room.status === 'counting' || (existingGame && existingGame.isDrawing));
      if(isRoomPlaying){
        if(isExistingPlayer){
          console.log(`[REJOIN ALLOWED] ${roomId} - ${userId} is existing player, allowing rejoin during playing (crash recovery)`);
          isRejoinAfterDisconnect = true;
        } else if(roomId.startsWith('SOLO-')){
          // Phong SOLO khong nhan du bi, giu chan nhu cu
          console.log(`[JOIN BLOCKED SOLO] ${roomId} - Solo room is playing, new user ${userId} cannot join as reserve`);
          return socket.emit('join-blocked-playing', {roomId, message: 'Phòng Solo đang quay số, không thể vào dự bị!'});
        } else {
          // DU BI: cho vao phong dang quay o vi tri du bi cho van sau (khong chan nhu truoc).
          // Van phai qua mat khau + check so du/mode o duoi nhu nguoi thuong.
          isReserveJoin = true;
          console.log(`[RESERVE JOIN] ${roomId} - Room is playing/counting, new user ${userId} joins as RESERVE for next game`);
        }
      }
    }
    // Bỏ qua check mật khẩu cho người đã trong phòng vào lại (quên pass sau khi crash)
    if(!isRejoinAfterDisconnect && room.password && room.password!==password) return socket.emit('error','Sai mật khẩu phòng');
    // ===== DIEU KIEN VAO PHONG CHOI VOI NGUOI THAT: phong that chi nhan tien that, phong demo chi nhan demo =====
    // - Phong SOLO (choi voi bot): mien, demo thoai mai.
    // - Phong cuoc = 0: mien.
    // - Nguoi da co ghe (rejoin / dang trong phong): mien, de khong bi kick giua van vi so du doi.
    // - Phong trong (chua ai): mien, nguoi vao dau tien se dinh mode phong.
    if(!isExistingPlayer && !isRejoinAfterDisconnect && !roomId.startsWith('SOLO-')){
      const betToJoin = room.bet_amount || room.bet || 0;
      const _joinTicketsTmp = extractTicketsFromClient({tickets, ticket, ticketColor});
      const _joinTicketCount = (_joinTicketsTmp && _joinTicketsTmp.length>0) ? _joinTicketsTmp.length : 1;
      const _betTotalToJoin = betToJoin * _joinTicketCount;
      if(betToJoin > 0){
        const { data: existingPlayers } = await supabase.from('room_players').select('*').eq('room_id', roomId);
        const roomIsDemoJoin = getRoomIsDemo(existingPlayers, room.host_id || roomHosts.get(roomId));
        if(roomIsDemoJoin !== null){
          const profJoin = await getProfileById(userId);
          const realJoin = profJoin?.balance || 0;
          const demoJoin = profJoin?.demo_balance || 0;
          if(roomIsDemoJoin === false && realJoin < _betTotalToJoin){
            const msg = _joinTicketCount>1 ? `Phòng này chơi tiền thật, ${ _joinTicketCount} vé × ${betToJoin.toLocaleString()} = ${_betTotalToJoin.toLocaleString()} xu. Bạn chỉ có ${realJoin.toLocaleString()} xu thật. Nạp thêm hoặc vào phòng demo.` : `Phòng này chơi tiền thật, cần số dư thật ≥ ${betToJoin.toLocaleString()} xu. Bạn chỉ có ${realJoin.toLocaleString()} xu thật. Nạp thêm hoặc vào phòng demo.`;
            socket.emit('join-blocked-no-real-balance', { roomId, betAmount: _betTotalToJoin, betPerTicket: betToJoin, ticketCount: _joinTicketCount, balance: realJoin, demoBalance: demoJoin, message: msg });
            return socket.emit('error', msg);
          }
          if(roomIsDemoJoin === true && demoJoin < _betTotalToJoin){
            const msg = _joinTicketCount>1 ? `Phòng này chơi demo, ${ _joinTicketCount} vé × ${betToJoin.toLocaleString()} = ${_betTotalToJoin.toLocaleString()} demo. Bạn chỉ có ${demoJoin.toLocaleString()} demo.` : `Phòng này chơi demo, cần số dư demo ≥ ${betToJoin.toLocaleString()} demo. Bạn chỉ có ${demoJoin.toLocaleString()} demo.`;
            socket.emit('join-blocked-no-demo-balance', { roomId, betAmount: _betTotalToJoin, betPerTicket: betToJoin, ticketCount: _joinTicketCount, balance: realJoin, demoBalance: demoJoin, message: msg });
            return socket.emit('error', msg);
          }
        }
      }
    }
        // FIX GHOST ROOM: vao phong moi phai ROI KENH PHONG CU truoc. Neu khong, socket van
    // nam trong kenh phong cu -> GET /api/rooms dem no la "dang choi" mai, phong cu
    // hien hoai du khong con ai that su o do (socket.data.roomId bi ghi de nen server
    // cung khong biet socket con o phong cu).
    try{ if(socket.data.roomId && socket.data.roomId !== roomId) socket.leave(socket.data.roomId); }catch(e){}
socket.join(roomId);
    socket.data.userId = userId;
    socket.data.roomId = roomId;
    // AUTO-KICK: vao phong khi waiting + khong phai host + chua san sang -> bat dau dem 30s.
    // Vao lai giua van dang quay (rejoin) thi khong dem, vi luc do khong can bam San sang.
    try{
      const _hostJoin = room.host_id || roomHosts.get(roomId);
      const _isPlayingJoin = (room.status === 'playing' || room.status === 'counting');
      if(!_isPlayingJoin && !isReserveJoin && _hostJoin !== userId){
        const _rm = roomReadyStates.get(roomId);
        if(!(_rm && _rm.get(userId))) _markNotReadySince(roomId, userId);
      }
    }catch(e){}
    // Track for private chat
    if(!connectedUserSockets.has(userId)){
      connectedUserSockets.set(userId, new Set());
    }
    connectedUserSockets.get(userId).add(socket.id);
    const {data: existList} = await supabase.from('room_players').select('*').eq('room_id',roomId).eq('user_id',userId);
    // Kiểm tra giới hạn phòng - đã tăng từ 5 lên 10
    const {data: allPlayersCheck} = await supabase.from('room_players').select('id').eq('room_id',roomId);
    const maxPlayersAllowed = Math.max(room.max_players || 5, 10); // ép 10
    if((!existList || existList.length===0) && allPlayersCheck && allPlayersCheck.length >= maxPlayersAllowed){
      return socket.emit('error','Phòng đã đầy ('+maxPlayersAllowed+' người)! Vui lòng chọn phòng khác.');
    }
    if(!existList || existList.length===0){
      // VALIDATE VE (MULTI): ve do client gui len luc vao phong phai dung luat, sai luat thi KHONG NHAN, khong tu doi ve.
      const _joinList = extractTicketsFromClient({tickets, ticket, ticketColor});
      if(_joinList && _joinList.length===0){
        return socket.emit('error','Vé không hợp lệ: mỗi hàng phải có đúng 5 số, mỗi số phải nằm đúng khoảng của cột đó và không trùng số. Vui lòng chọn vé khác.');
      }
      // VE TU SINH KHI JOIN: neu client khong gui ve, sinh 1 ve tranh toan bo so cua ve CUNG MAU da co trong phong.
      // (Mau khac thi khong can tranh.) Ve client gui len thi giu nguyen, khong tu doi.
      let _joinListFinal = (_joinList && _joinList.length>0) ? _joinList : null;
      if(!_joinListFinal){
        let _usedJoin = new Set();
        try{
          const {data: _existingJoin} = await supabase.from('room_players').select('ticket, ticket_color').eq('room_id', roomId);
          if(_existingJoin && _existingJoin.length>0){
            const _mapJoin = collectUsedNumbersByColor(_existingJoin);
            const _keyJoin = normalizeTicketColor(ticketColor || '#00d2ff');
            if(_mapJoin.has(_keyJoin)) _usedJoin = _mapJoin.get(_keyJoin);
          }
        }catch(e){}
        _joinListFinal = [{ticket: generateLotoTicketExcluding(_usedJoin), color: ticketColor || '#00d2ff'}];
      }
      const _joinPacked = packTicketsForDB(_joinListFinal);
      const finalTicket = _joinPacked.ticket;
      const username = await getUsernameById(userId);
      const color = _joinPacked.ticket_color;
      // FIX: ep is_demo theo mode phong - khong cho lan that/demo, khong tu doi that->demo nhu truoc.
      // Phong that => vao bang that, phong demo => vao bang demo. Phong trong / SOLO / cuoc 0 moi xet theo so du nguoi vao.
      let is_demo = !!isDemo;
      try{
        const prof = await getProfileById(userId);
        const betToCheck = room.bet_amount || room.bet || 0;
        const { data: playersForMode } = await supabase.from('room_players').select('*').eq('room_id', roomId);
        const roomModeIsDemo = getRoomIsDemo(playersForMode, room.host_id || roomHosts.get(roomId));
        if(roomModeIsDemo !== null){
          is_demo = roomModeIsDemo;
        } else if(prof){
          const realBal = prof.balance||0;
          const demoBal = prof.demo_balance||0;
          if(realBal >= betToCheck) is_demo = false;
          else if(demoBal >= betToCheck) is_demo = true;
        }
        console.log(`[JOIN MODE] user=${userId} real=${prof?.balance||0} demo=${prof?.demo_balance||0} bet=${betToCheck} roomIsDemo=${roomModeIsDemo} clientIsDemo=${!!isDemo} => final is_demo=${is_demo}`);
      }catch(e){ console.log('[JOIN MODE calc error]', e.message); }
      await supabase.from('room_players').insert({room_id:roomId, user_id:userId, username: username, ticket: finalTicket, ticket_color: color, is_bot:false, is_demo});
    } else if(existList.length>1){
      for(let i=1;i<existList.length;i++){
        await supabase.from('room_players').delete().eq('id', existList[i].id);
      }
    }
    const {data: players} = await supabase.from('room_players').select('*').eq('room_id',roomId);
    // DU BI: danh dau TRUOC khi attachReady/players-update de badge hien "Du bi" ngay tu dau.
    // Chi danh dau khi that su la nguoi moi vao luc dang quay (isReserveJoin), rejoin giu nguyen trang thai cu.
    // Check lai status phong: van vua ket thuc trong luc dang join thi vao nhu nguoi thuong luon.
    if(isReserveJoin){
      try{
        const {data: _roomNowJoin} = await supabase.from('rooms').select('status').eq('id', roomId).single();
        const _gNowJoin = activeGames.get(roomId);
        if((_roomNowJoin && (_roomNowJoin.status==='playing' || _roomNowJoin.status==='counting')) || (_gNowJoin && _gNowJoin.isDrawing)){
          addReservePlayer(roomId, userId);
        } else {
          isReserveJoin = false;
          console.log(`[RESERVE JOIN RACE] ${roomId} - game ended while joining, ${userId} joins as normal player`);
        }
      }catch(e){ addReservePlayer(roomId, userId); }
    }
    // SELF-HEAL HOST: host_id null HOAC tro toi nguoi da roi -> gan cho nguoi that vao som nhat.
    // Truoc day chi xu ly khi host_id null, nen phong co host cu da roi thi mai khong co host moi.
    const effectiveHostId = await ensureRoomHost(roomId);
    if(effectiveHostId) roomHosts.set(roomId, effectiveHostId);
    if(effectiveHostId && room.host_id && effectiveHostId !== room.host_id){
      const _nh = (players||[]).find(p=>p.user_id===effectiveHostId);
      io.to(roomId).emit('host-changed', { roomId, oldHostId: room.host_id, newHostId: effectiveHostId, newHostUsername: (_nh && _nh.username) || '', reason: 'host_healed', message: `👑 ${(_nh && _nh.username) || 'Người chơi'} đã trở thành chủ phòng!` });
    }
    // Add ready info to players - chu phong mac dinh ready, kem badge cho tam ve
    const playersWithReady = attachReady(roomId, players, effectiveHostId || room.host_id || roomHosts.get(roomId));
    io.to(roomId).emit('players-update', playersWithReady);

    if(isRejoinAfterDisconnect){
      try{
        const game = activeGames.get(roomId);
        const {data: allPlayersNow} = await supabase.from('room_players').select('*').eq('room_id', roomId);
        if(game){
          game.players = excludeReserveFromGamePlayers(roomId, allPlayersNow || []); // du bi khong vao game.players
          const realNow = Math.max(1, filterPlayingRealPlayers(roomId, allPlayersNow).length); // chi dem nguoi dang choi
          const restoredExpected = Math.max(1, realNow);
          console.log(`[RECONNECT SUCCESS] ${roomId} - ${userId} reconnected, expectedAcks ${game.expectedAcks} -> ${restoredExpected}`);
          game.expectedAcks = restoredExpected;
          if(game._originalExpectedAcks) delete game._originalExpectedAcks;
          const reconUsername = await getUsernameById(userId) || 'Người chơi';
          io.to(roomId).emit('player-reconnected', {userId, username: reconUsername, roomId, message: `✅ ${reconUsername} đã kết nối lại!`});
          io.to(roomId).emit('toast', {message: `✅ ${reconUsername} đã kết nối lại!`, type:'success'});
          io.to(roomId).emit('sync-waiting', {roomId, drawIndex: game.currentDrawIndex, got: game.clientAcks?game.clientAcks.size:0, expected: game.expectedAcks, need: Math.max(0, game.expectedAcks - (game.clientAcks?game.clientAcks.size:0))});
          
          // DU BI vao lai thi KHONG resume (game dang cho nguoi dang choi, khong phai cho du bi)
          if(game.isPausedForReconnect && !isReservePlayer(roomId, userId)){
            console.log(`[RECONNECT RESUME SOLO] ${roomId} - Resuming paused solo game for ${userId}`);
            game.isPausedForReconnect = false;
            game.waitingForReconnect = false;
            if(game.resumeDraw){
              game.timeout = setTimeout(()=>{ try{ game.resumeDraw(); }catch(e){ console.log('resume draw error', e.message); } }, 1500);
              io.to(roomId).emit('game-resumed-reconnect', {roomId, userId, username: reconUsername, message: `▶️ Game tiếp tục sau khi ${reconUsername} kết nối lại!`});
              io.to(roomId).emit('toast', {message: `▶️ Solo tiếp tục quay!`, type:'success'});
            }
          }
          
          if(game.drawn && game.drawn.length>0){
            const currentRoomAudioMode = game.audioMode || roomAudioModes.get(roomId) || DEFAULT_AUDIO_MODE;
            socket.emit('reconnect-sync', {
              roomId,
              drawn: [...game.drawn],
              currentNumber: game.drawn[game.drawn.length-1],
              drawIndex: game.currentDrawIndex,
              totalDrawn: game.drawn.length,
              expected: game.expectedAcks,
              isReconnect: true,
              message: `📥 Đã bỏ lỡ ${game.drawn.length} số trong lúc mất kết nối, đang đồng bộ...`
            });
            socket.emit('number-drawn', {number: game.drawn[game.drawn.length-1], drawn: [...game.drawn], audioVariant: getAudioVariantForNumber(game.drawn[game.drawn.length-1], game.currentDrawIndex, roomId), drawIndex: game.currentDrawIndex, roomId, audioMode: currentRoomAudioMode, isReconnectSync: true});
            
            if(game.pendingWin){
              const pw = game.pendingWin;
              const winners = pw.winners || [];
              const isWinnerSelf = winners.some(w=>w.player && w.player.user_id===userId);
              socket.emit('win-pending', {
                roomId,
                winningNumber: pw.winningNumber,
                winners: winners.map(w=>({user_id:w.player.user_id, username:w.player.username})),
                drawIndex: pw.drawIndex,
                isReconnect: true,
                isWinnerSelf,
                message: isWinnerSelf ? `🎉 Bạn đã thắng với số ${pw.winningNumber} trong lúc mất kết nối!` : `Có người thắng với số ${pw.winningNumber} trong lúc bạn offline...`
              });
            }

            try{
              const {data: roomNow} = await supabase.from('rooms').select('*').eq('id', roomId).single();
              if(roomNow && roomNow.status==='finished' && roomNow.winner_id){
                const winnerId = roomNow.winner_id;
                if(winnerId===userId){
                  socket.emit('game-won-offline', {
                    roomId,
                    winnerId,
                    isSelfWinner: true,
                    winningNumber: game.drawn[game.drawn.length-1],
                    drawn: [...game.drawn],
                    message: `🏆 Bạn đã thắng trong lúc mất kết nối! Tiền thưởng đã cộng.`,
                    reason: 'won_while_offline'
                  });
                } else {
                  socket.emit('game-ended-offline', {
                    roomId,
                    winnerId,
                    isSelfWinner: false,
                    message: `Trò chơi đã kết thúc trong lúc bạn offline.`,
                    reason: 'finished_while_offline'
                  });
                }
              }
            }catch(e){ console.log('check finished while offline error', e.message); }
          }
        } else {
          const {data: roomNow} = await supabase.from('rooms').select('*').eq('id', roomId).single();
          if(roomNow && roomNow.current_numbers && roomNow.current_numbers.length>0){
            socket.emit('reconnect-sync', {
              roomId,
              drawn: [...roomNow.current_numbers],
              currentNumber: roomNow.current_numbers[roomNow.current_numbers.length-1],
              totalDrawn: roomNow.current_numbers.length,
              isReconnect: true,
              fromDB: true
            });
          }
          const reconUsername = await getUsernameById(userId) || 'Người chơi';
          io.to(roomId).emit('player-reconnected', {userId, username: reconUsername, roomId});
        }
      }catch(e){ console.log('reconnect restore error', e.message); }
    }

    // Emit room-info with hostId and status
    const hostIdToSend = room.host_id || roomHosts.get(roomId) || null;
    io.to(roomId).emit('room-info', {...room, hostId: hostIdToSend, host_id: hostIdToSend, status: room.status || 'waiting', isPlaying: room.status==='playing', reserveUserIds: getReserveUserIds(roomId)});
    const currentAudioMode = roomAudioModes.get(roomId) || room.audio_mode || DEFAULT_AUDIO_MODE;
    io.to(roomId).emit('room-audio-mode', {roomId, mode: currentAudioMode});
    socket.emit('room-audio-mode', {roomId, mode: currentAudioMode});
    const joinedPlayer = players.find(p=>p.user_id===userId);
    // FIX: tra rieng ve cu ve cho nguoi vua join - client luu vao localStorage de lan sau văng van gui lai dung ve nay
    if(joinedPlayer && joinedPlayer.ticket){
      const _jt = normalizePlayerTickets(joinedPlayer);
      socket.emit('my-ticket', {roomId, ticket: joinedPlayer.ticket, ticketColor: joinedPlayer.ticket_color, tickets: _jt.map(x=>({ticket:x.ticket, color:x.color})), ticketCount: _jt.length||1, userId});
    }
    const joinedUsername = joinedPlayer ? (joinedPlayer.username || await getUsernameById(userId) || 'Người chơi') : (await getUsernameById(userId) || 'Người chơi');
    io.to(roomId).emit('player-joined', {userId, username: joinedUsername, roomId, isReserve: isReserveJoin});
    // ===== DU BI: thong bao cho CA PHONG biet co nguoi vao du bi =====
    if(isReserveJoin){
      const _reserveMsg = `🪑 ${joinedUsername} đã vào phòng ở vị trí dự bị, chờ ván sau!`;
      io.to(roomId).emit('player-joined-reserve', {roomId, userId, username: joinedUsername, isReserve: true, message: _reserveMsg});
      io.to(roomId).emit('toast', {message: _reserveMsg, type:'info'});
      io.to(roomId).emit('chat-message', {roomId, userId, username: 'Hệ thống', text: _reserveMsg, isSystem: true, isReserve: true, timestamp: new Date().toLocaleTimeString('vi-VN', {hour:'2-digit', minute:'2-digit', timeZone:'Asia/Ho_Chi_Minh'})});
      socket.emit('reserve-status', {roomId, userId, isReserve: true, message: '🪑 Ván đang diễn ra, bạn đang ở vị trí dự bị. Khi ván kết thúc, hãy bấm Sẵn sàng để chơi ván sau!'});
      socket.emit('toast', {message: '🪑 Bạn đang dự bị, chờ ván kết thúc rồi bấm Sẵn sàng nhé!', type:'info'});
    }

    // ===== FIX: Cập nhật số lượng máy khi có người vào giữa trận =====
    try{
      const game = activeGames.get(roomId);
      if(game){
        // DU BI: KHONG them vao game.players/originalPlayers, KHONG doi expectedAcks,
        // chi gui trang thai van dang quay o duoi de ho xem duoc bang so.
        const _isReserveJoiner = isReserveJoin || isReservePlayer(roomId, userId);
        const realPlayersNow = filterPlayingRealPlayers(roomId, players); // chi nguoi dang choi, khong dem du bi
        const oldExpected = game.expectedAcks;
        const newExpected = _isReserveJoiner ? oldExpected : Math.max(1, realPlayersNow.length);
        
        // Kiểm tra xem player đã có trong game chưa
        const alreadyInGame = game.players.some(p=>p.user_id===userId && !p.is_bot);
        if(!alreadyInGame && !_isReserveJoiner && game.isDrawing){
          // Thêm player mới vào danh sách game
          const newPlayerData = players.find(p=>p.user_id===userId);
          if(newPlayerData){
            game.players.push(newPlayerData);
            game.originalPlayers.push(newPlayerData);
          }
        }
        
        if(newExpected !== oldExpected){
          console.log(`[PLAYER JOINED MID-GAME] ${roomId} - Player ${joinedUsername} (${userId}) joined during game. expectedAcks ${oldExpected} -> ${newExpected} (total real players: ${realPlayersNow.length})`);
          game.expectedAcks = newExpected;
          
          // Gửi thông tin cập nhật cho tất cả clients
          io.to(roomId).emit('sync-player-count-updated', {
            roomId,
            oldExpected,
            newExpected,
            totalPlayers: realPlayersNow.length,
            joinedUserId: userId,
            joinedUsername,
            message: `Có người mới vào phòng, giờ cần chờ ${newExpected} máy`
          });
          
          // Nếu đang chờ ack, kiểm tra lại xem đã đủ chưa với số mới
          if(game.waitingForAcks){
            console.log(`[SYNC] ${roomId} - After join, waiting ${game.clientAcks.size}/${game.expectedAcks} acks`);
          }
        }
        
        // Gửi trạng thái game hiện tại cho người mới vào (du bi nhan ca khi chua quay so nao)
        if(game.drawn && (game.drawn.length > 0 || _isReserveJoiner)){
          if(_isReserveJoiner && game.drawn.length > 0){
            socket.emit('reconnect-sync', {
              roomId,
              drawn: [...game.drawn],
              currentNumber: game.drawn[game.drawn.length-1],
              drawIndex: game.drawn.length-1,
              totalDrawn: game.drawn.length,
              isReserve: true,
              message: '🪑 Bạn đang dự bị, đang xem ván hiện tại. Ván kết thúc hãy bấm Sẵn sàng!'
            });
          }
          socket.emit('game-state-sync', {
            roomId,
            drawn: [...game.drawn],
            currentDrawIndex: game.currentDrawIndex,
            expectedAcks: game.expectedAcks,
            totalPlayers: realPlayersNow.length,
            isPlaying: game.isDrawing,
            isReserve: _isReserveJoiner,
            waitingForAcks: game.waitingForAcks,
            gotAcks: game.clientAcks.size
          });
          console.log(`[MID-GAME JOIN] ${roomId} - Sent game state to new player ${joinedUsername}: ${game.drawn.length} numbers drawn, waiting ${game.clientAcks.size}/${game.expectedAcks}`);
        }
      }
    }catch(e){
      console.log('mid-game join sync error', e.message);
    }
  });


  // ===== MODULAR GAMES SOCKET - CARO + BAU CUA DÙNG CHUNG VÍ =====
  // Lưu room cho modular games
  if(!global.modularRooms) global.modularRooms = new Map();

  socket.on('modular-join', async ({roomId, gameId, userId})=>{
    if(!roomId||!gameId||!userId) return;
        // FIX GHOST ROOM: nhu join-room - roi kenh phong cu truoc. Truoc day modular-join
    // khong set socket.data.userId/roomId nen socket mac ket trong kenh cu mai.
    try{ if(socket.data.roomId && socket.data.roomId !== roomId) socket.leave(socket.data.roomId); }catch(e){}
    socket.data.userId = userId;
    socket.data.roomId = roomId;
socket.join(roomId);
    // FIX PRIVATE CHAT: modular-join truoc day khong dang ky connectedUserSockets (khac join-room / create-solo)
    // nen chu phong / nguoi choi Caro gui private-message bi roi vao fallback, de mat tin. Dang ky giong join-room.
    if(!connectedUserSockets.has(userId)){
      connectedUserSockets.set(userId, new Set());
    }
    connectedUserSockets.get(userId).add(socket.id);
    if(!global.modularRooms.has(roomId)){
      global.modularRooms.set(roomId, {gameId, players:[], pot:0, bets:{}, board: gameId==='caro'?Array(15).fill(0).map(()=>Array(15).fill('')):null, currentTurn:null});
    }
    const mRoom = global.modularRooms.get(roomId);
    if(!mRoom.players.find(p=>p.userId===userId)){
      const username = await getUsernameById(userId) || 'Người chơi';
      mRoom.players.push({socketId:socket.id, userId, username, joinedAt:Date.now()});
    }
    // Caro: 2 người bắt đầu
    if(gameId==='caro' && mRoom.players.length===2){
      mRoom.currentTurn = mRoom.players[0].socketId;
      mRoom.symbols = {[mRoom.players[0].socketId]:'X', [mRoom.players[1].socketId]:'O'};
      io.to(roomId).emit('modular-start', {gameId, roomId, players:mRoom.players, symbols:mRoom.symbols, currentTurn:mRoom.currentTurn, pot:mRoom.pot});
      // gửi riêng symbol
      mRoom.players.forEach(p=>{
        io.to(p.socketId).emit('caro-start', {gameId, roomId, symbol:mRoom.symbols[p.socketId], opponent:mRoom.players.find(x=>x.socketId!==p.socketId), pot:mRoom.pot});
      });
    }
    // Bau cua: cập nhật phòng
    if(gameId==='baucua'){
      io.to(roomId).emit('baucua-room-update', {roomId, players:mRoom.players, pot:mRoom.pot, bets:mRoom.bets});
    }
    io.to(roomId).emit('modular-players-update', {roomId, gameId, players:mRoom.players});
  });

  socket.on('modular-bet', async ({roomId, gameId, userId, amount, bets})=>{
    try{
      if(!roomId||!gameId||!userId||!amount) return;
      // trừ tiền chung ví
      const result = await deductBalanceSupabase(userId, amount, gameId, roomId, `Cược ${amount} ${gameId} phòng ${roomId}`);
      const mRoom = global.modularRooms.get(roomId);
      if(mRoom){
        mRoom.bets[userId] = {amount, bets: bets||{}, userId};
        mRoom.pot = Object.values(mRoom.bets).reduce((a,b)=>a+Number(b.amount||0),0);
        io.to(roomId).emit('modular-bet-update', {roomId, gameId, bets:mRoom.bets, pot:mRoom.pot, userId, balance: result.balance, demo_balance: result.demo_balance});
        io.to(roomId).emit('baucua-pot-update', {pot:mRoom.pot, bets:mRoom.bets});
      }
      socket.emit('bet-result', {ok:true, balance:result.balance, demo_balance:result.demo_balance, amount});
    }catch(e){
      socket.emit('bet-result', {ok:false, error:e.message});
      socket.emit('modular-error', {error:e.message});
    }
  });

  socket.on('caro-move', async ({roomId, r, c, userId})=>{
    const mRoom = global.modularRooms?.get(roomId);
    if(!mRoom||mRoom.gameId!=='caro') return;
    if(mRoom.currentTurn && mRoom.currentTurn!==socket.id) return;
    if(mRoom.board[r][c]!=='') return;
    const symbol = mRoom.symbols[socket.id];
    mRoom.board[r][c]=symbol;
    const win = checkCaroWin(mRoom.board, r, c);
    const draw = mRoom.board.flat().every(v=>v!=='');
    io.to(roomId).emit('caro-move-made', {roomId, r, c, symbol, playerId:socket.id, userId});

    if(win||draw){
      const pot = mRoom.pot || (mRoom.players.length*5000);
      if(win){
        const winner = mRoom.players.find(p=>p.socketId===socket.id);
        if(winner){
          const reward = Math.floor(pot*0.9) || 9000; // 90% pot
          try{
            await addRewardSupabase(winner.userId, reward, 'caro', roomId, `Thắng Caro ${reward} xu phòng ${roomId}`, false);
          }catch{}
          io.to(roomId).emit('caro-game-end', {roomId, winner:winner, symbol, pot, reward, reason:'win'});
        }
      }else{
        // hòa hoàn tiền
        for(const p of mRoom.players){
          const b = mRoom.bets[p.userId]?.amount || 5000;
          try{ await addRewardSupabase(p.userId, b, 'caro', roomId, `Hòa Caro hoàn ${b}`, true); }catch{}
        }
        io.to(roomId).emit('caro-game-end', {roomId, winner:null, reason:'draw', pot});
      }
      // reset sau 5s
      setTimeout(()=>{ if(global.modularRooms.has(roomId)){ const rm=global.modularRooms.get(roomId); rm.board=Array(15).fill(0).map(()=>Array(15).fill('')); rm.currentTurn=rm.players[0]?.socketId; rm.pot=0; rm.bets={}; }}, 5000);
    }else{
      const other = mRoom.players.find(p=>p.socketId!==socket.id);
      if(other) mRoom.currentTurn = other.socketId;
      io.to(roomId).emit('caro-turn-change', {roomId, currentTurn:mRoom.currentTurn});
    }
  });

  socket.on('baucua-shake', async ({roomId, userId})=>{
    const mRoom = global.modularRooms?.get(roomId);
    if(!mRoom||mRoom.gameId!=='baucua') return;
    const ANIMALS=['bau','cua','tom','ca','nai','ga'];
    const result=[ANIMALS[Math.floor(Math.random()*6)], ANIMALS[Math.floor(Math.random()*6)], ANIMALS[Math.floor(Math.random()*6)]];
    mRoom.lastResult=result;
    const counts={}; result.forEach(id=>counts[id]=(counts[id]||0)+1);
    // tính thưởng từng người
    for(const pid of Object.keys(mRoom.bets)){
      const betData = mRoom.bets[pid];
      let win=0;
      if(betData.bets){
        for(const [animal, amt] of Object.entries(betData.bets)){
          const cnt=counts[animal]||0;
          if(cnt>0) win+= Number(amt) + Number(amt)*cnt;
        }
      }else{
        // bet đơn giản: đặt vào 1 con
        const animal = betData.animal || 'bau';
        const cnt=counts[animal]||0;
        if(cnt>0) win+= betData.amount + betData.amount*cnt;
      }
      if(win>0){
        try{ await addRewardSupabase(pid, win, 'baucua', roomId, `Thắng Bầu Cua ${win} - ${result.join(',')}`, false); }catch{}
        const playerSocket = mRoom.players.find(p=>p.userId===pid);
        if(playerSocket) io.to(playerSocket.socketId).emit('baucua-result-private', {result, win, counts});
      }
    }
    io.to(roomId).emit('baucua-result', {roomId, result, counts, pot:mRoom.pot});
    mRoom.bets={}; mRoom.pot=0;
  });

  socket.on('modular-leave', ({roomId, userId})=>{
    const mRoom = global.modularRooms?.get(roomId);
    if(mRoom){
      mRoom.players = mRoom.players.filter(p=>p.userId!==userId);
      if(mRoom.players.length===0) global.modularRooms.delete(roomId);
      else io.to(roomId).emit('modular-players-update', {roomId, players:mRoom.players});
    }
  });

  function checkCaroWin(board, r, c){
    const dirs=[[0,1],[1,0],[1,1],[1,-1]];
    for(let [dr,dc] of dirs){
      let count=1;
      for(let i=1;i<5;i++){ let nr=r+dr*i,nc=c+dc*i; if(nr<0||nr>=15||nc<0||nc>=15||board[nr][nc]!==board[r][c]) break; count++; }
      for(let i=1;i<5;i++){ let nr=r-dr*i,nc=c-dc*i; if(nr<0||nr>=15||nc<0||nc>=15||board[nr][nc]!==board[r][c]) break; count++; }
      if(count>=5) return true;
    }
    return false;
  }

  // ===================== END MODULAR GAMES SOCKET =====================


  socket.on('create-solo', async ({userId, botCount, betAmount, ticket, ticketColor, tickets, isDemo})=>{
    // VALIDATE VE (MULTI): ve do client gui len luc tao phong SOLO phai dung luat, sai luat thi KHONG NHAN.
    const _soloListTmp = extractTicketsFromClient({tickets, ticket, ticketColor});
    if(_soloListTmp && _soloListTmp.length===0){
      return socket.emit('error','Vé không hợp lệ: mỗi hàng phải có đúng 5 số, mỗi số phải nằm đúng khoảng của cột đó và không trùng số. Vui lòng chọn vé khác.');
    }
    const roomId = 'SOLO-'+nanoid(6).toUpperCase();
    const fee = Math.max(5, 20 - (botCount-1)*2);
    await supabase.from('rooms').insert({id:roomId, host_id:userId, bet_amount:betAmount, max_players:botCount+1, fee_percent:fee, status:'waiting', name:`Solo ${botCount} bot`});
    const username = await getUsernameById(userId);
    const color = ticketColor || '#00d2ff';
    let is_demo = !!isDemo;
    try{
      const profSolo = await getProfileById(userId);
      const betSolo = (betAmount||0) * ((_soloListTmp && _soloListTmp.length>0) ? _soloListTmp.length : 1);
      if(profSolo){
        if((profSolo.balance||0) >= betSolo) is_demo = false;
        else if((profSolo.demo_balance||0) >= betSolo) is_demo = true;
        console.log(`[SOLO BUG1 FIX] user=${userId} real=${profSolo.balance} demo=${profSolo.demo_balance} bet=${betSolo} final is_demo=${is_demo}`);
      }
    }catch(e){}
    const _soloPacked = packTicketsForDB((_soloListTmp && _soloListTmp.length>0) ? _soloListTmp : [{ticket: generateLotoTicket(), color}]);
    await supabase.from('room_players').insert({room_id:roomId, user_id:userId, username: username, ticket: _soloPacked.ticket, ticket_color: _soloPacked.ticket_color, is_bot:false, is_demo});
    const botColors = ['#ff6b35','#9c27b0','#00bcd4','#e91e63','#4caf50','#ff9800'];
    // BOT SOLO: moi bot 1 mau khac nhau (cycle 6 mau). Neu mau bot trung mau nguoi choi (nguoi chon #ff6b35
    // trung Bot 1) hoac 2 bot trung mau nhau khi botCount>6, ve bot phai tranh so cua ve CUNG MAU da co.
    // Mau khac nhau thi trung so thoai mai, khong can tranh.
    const _usedByColorSolo = collectUsedNumbersByColor([{ticket: _soloPacked.ticket, ticket_color: _soloPacked.ticket_color}]);
    for(let i=0;i<botCount;i++){
      const _botColor = botColors[i % botColors.length];
      const _keyBot = normalizeTicketColor(_botColor);
      const _usedBot = _usedByColorSolo.has(_keyBot) ? _usedByColorSolo.get(_keyBot) : new Set();
      const _botTicket = generateLotoTicketExcluding(_usedBot);
      if(!_usedByColorSolo.has(_keyBot)) _usedByColorSolo.set(_keyBot, new Set());
      for(const _n of getTicketNumbers(_botTicket)) _usedByColorSolo.get(_keyBot).add(_n);
      await supabase.from('room_players').insert({room_id:roomId, is_bot:true, bot_name:`Bot ${i+1}`, ticket: _botTicket, ticket_color: _botColor, is_demo:false});
    }
        // FIX GHOST ROOM: roi kenh phong cu truoc khi vao phong solo.
    try{ if(socket.data.roomId && socket.data.roomId !== roomId) socket.leave(socket.data.roomId); }catch(e){}
socket.join(roomId);
    socket.data.userId = userId;
    socket.data.roomId = roomId;
    if(!connectedUserSockets.has(userId)){
      connectedUserSockets.set(userId, new Set());
    }
    connectedUserSockets.get(userId).add(socket.id);
    socket.emit('solo-created', {roomId, fee});
    const {data: players} = await supabase.from('room_players').select('*').eq('room_id',roomId);
    io.to(roomId).emit('players-update', players);
    const {data: room} = await supabase.from('rooms').select('*').eq('id',roomId).single();
    io.to(roomId).emit('room-info', room);
    const currentAudioMode = roomAudioModes.get(roomId) || room.audio_mode || DEFAULT_AUDIO_MODE;
    io.to(roomId).emit('room-audio-mode', {roomId, mode: currentAudioMode});
    socket.emit('room-audio-mode', {roomId, mode: currentAudioMode});
    const joinedPlayer = players.find(p=>p.user_id===userId);
    const joinedUsername = joinedPlayer ? (joinedPlayer.username || await getUsernameById(userId) || 'Người chơi') : (await getUsernameById(userId) || 'Người chơi');
    io.to(roomId).emit('player-joined', {userId, username: joinedUsername, roomId});
  });

    socket.on('start-game', async ({roomId, userId})=>{
    if(activeGames.has(roomId)) return;

    // === NEW: CHECK HOST + READY ===
    try{
      const {data: roomCheck} = await supabase.from('rooms').select('*').eq('id', roomId).single();
      // Dang dem nguoc thi khong start lai (tranh start 2 lan lam mat trang thai du bi cua nguoi vao trong luc dem nguoc)
      if(roomCheck && roomCheck.status === 'counting'){
        console.log(`[BLOCKED] ${roomId} start blocked - room is counting`);
        return;
      }
      // Khong con game dang chay -> nguoi du bi cua van truoc (neu con sot) thanh nguoi choi thuong truoc khi check ready
      promoteReservePlayers(roomId, 'start_game', false);
      let hostId = roomCheck ? roomCheck.host_id : roomHosts.get(roomId);
      // SELF-HEAL: host_id tro toi nguoi da roi tu truoc (phong cu) -> gan host moi truoc khi check,
      // neu khong se khong ai duoc cong nhan la host va nut Bat dau quay khong bao gio hien.
      try{
        const _isSoloStart = roomId && roomId.startsWith('SOLO-');
        if(!_isSoloStart){
          const healedHost = await ensureRoomHost(roomId);
          if(healedHost && healedHost !== hostId){
            hostId = healedHost;
            await broadcastPlayersWithReady(roomId);
          }
        }
      }catch(e){ console.log('[START-GAME] ensure host error', e.message); }
      // Chỉ chủ phòng mới được bắt đầu
      if(hostId && userId && hostId !== userId){
        console.log(`[BLOCKED] ${roomId} start blocked - ${userId} not host (${hostId})`);
        io.to(roomId).emit('toast', {message: '🚫 Chỉ chủ phòng mới được bắt đầu!', type:'warning'});
        return socket.emit('error', 'Chỉ chủ phòng mới được bắt đầu');
      }

      const {data: playersCheck, error: playersCheckErr} = await supabase.from('room_players').select('*').eq('room_id', roomId);
      if(playersCheckErr) console.log('[START-GAME] fetch players error', playersCheckErr.message);
      const realPlayersCheck = (playersCheck||[]).filter(p=>!p.is_bot);
      const isSoloRoomCheck = roomId && roomId.startsWith('SOLO-');
      // Chỉ check 2 người cho phòng riêng, solo thì bỏ qua
      if(!isSoloRoomCheck && realPlayersCheck.length < 2){
        console.log(`[BLOCKED] ${roomId} start blocked - only ${realPlayersCheck.length} real player(s), need 2`);
        io.to(roomId).emit('toast', {
          message: `⚠️ Phòng riêng cần ít nhất 2 người mới được bắt đầu! Hiện có ${realPlayersCheck.length}/2 người. Hãy chia sẻ ID phòng để mời thêm bạn!`,
          type: 'warning'
        });
        io.to(roomId).emit('game-error', {
          code: 'NEED_2_PLAYERS',
          message: 'Phòng riêng cần ít nhất 2 người',
          current: realPlayersCheck.length,
          required: 2
        });
        await supabase.from('rooms').update({status:'waiting'}).eq('id', roomId);
        return;
      }


      // ===== Check lai so du cua TAT CA truoc khi quay (ke ca nguoi vao phong tu truoc, so du co the da doi) =====
      if(!isSoloRoomCheck){
        const betStart = roomCheck.bet_amount || roomCheck.bet || 0;
        if(betStart > 0){
          const roomIsDemoStart = getRoomIsDemo(playersCheck, hostId);
          const lackingStart = [];
          for(const p of realPlayersCheck){
            const profStart = await getProfileById(p.user_id);
            const balStart = roomIsDemoStart ? (profStart?.demo_balance || 0) : (profStart?.balance || 0);
            const _needStart = betStart * getTicketCountForPlayer(p);
            if(balStart < _needStart) lackingStart.push({ userId: p.user_id, username: p.username, balance: balStart, needed: _needStart, betPerTicket: betStart, ticketCount: getTicketCountForPlayer(p) });
          }
          if(lackingStart.length > 0){
            console.log(`[BLOCKED] ${roomId} start blocked - ${lackingStart.length} players khong du so du`, lackingStart);
            io.to(roomId).emit('start-blocked-no-balance', { betAmount: betStart, isDemoRoom: roomIsDemoStart, lacking: lackingStart });
            io.to(roomId).emit('toast', { message: roomIsDemoStart
              ? `⚠️ Có ${lackingStart.length} người chưa đủ số dư demo ≥ ${betStart.toLocaleString()} demo, chưa bắt đầu được!`
              : `⚠️ Có ${lackingStart.length} người chưa đủ số dư thật ≥ ${betStart.toLocaleString()} xu, chưa bắt đầu được!`, type: 'warning' });
            await supabase.from('rooms').update({status:'waiting'}).eq('id', roomId);
            return;
          }
        }
      }

      // Kiểm tra tất cả non-host đã sẵn sàng chưa
      if(!isSoloRoomCheck){
        const readyMap = roomReadyStates.get(roomId);
        const nonHost = realPlayersCheck.filter(p=>p.user_id !== hostId);
        if(nonHost.length>0){
          const notReady = nonHost.filter(p=>{
            const isReady = readyMap ? readyMap.get(p.user_id) : false;
            return !isReady;
          });
          if(notReady.length>0){
            console.log(`[BLOCKED] ${roomId} start blocked - ${notReady.length} players not ready`);
            io.to(roomId).emit('start-blocked-not-ready', {ready: nonHost.length - notReady.length, total: nonHost.length});
            io.to(roomId).emit('toast', {message: `⚠️ Chờ ${notReady.length} người chưa sẵn sàng! (${nonHost.length - notReady.length}/${nonHost.length})`, type:'warning'});
            return;
          }
        }
      }
    }catch(e){
      console.log('[START-GAME] check host/ready error', e.message);
    }

    await supabase.from('rooms').update({status:'counting'}).eq('id',roomId);
    io.to(roomId).emit('countdown-start');
    setTimeout(async ()=>{
      // Check lại lần 2 ngay trước khi bắt đầu quay (tránh race khi có người out trong lúc đếm ngược)
      try{
        const {data: playersRecheck} = await supabase.from('room_players').select('*').eq('id', roomId).limit(1);
      }catch(e){}
      try{
        const {data: playersRecheck2} = await supabase.from('room_players').select('*').eq('room_id', roomId);
        // COUNTING LAST-MAN: neu phong da ket thuc do chi con 1 nguoi (roi phong tu y) thi KHONG ghi de ve waiting / game-cancelled
        try{ const {data: _roomRecheck} = await supabase.from('rooms').select('status').eq('id', roomId).single(); if(_roomRecheck && _roomRecheck.status==='finished') return; }catch(e){}
        const realRecheck = filterPlayingRealPlayers(roomId, playersRecheck2); // du bi vao luc dem nguoc khong tinh la nguoi choi van nay
        const isSoloRecheck = roomId && roomId.startsWith('SOLO-');
        if(!isSoloRecheck && realRecheck.length < 2){
          console.log(`[BLOCKED-COUNTDOWN] ${roomId} - not enough players after countdown (${realRecheck.length}/2)`);
          io.to(roomId).emit('toast', {message:'❌ Phòng riêng cần ít nhất 2 người, đã hủy bắt đầu! Mời thêm bạn vào.', type:'error'});
          promoteReservePlayers(roomId, 'countdown_cancelled_not_enough');
          await supabase.from('rooms').update({status:'waiting'}).eq('id', roomId);
          broadcastPlayersWithReady(roomId);
          io.to(roomId).emit('game-cancelled', {reason:'not_enough_players', current: realRecheck.length});
          return;
        }
      }catch(e){ console.log('recheck error', e.message); }

      await supabase.from('rooms').update({status:'playing', current_numbers:[]}).eq('id',roomId);
      const allNumbers = shuffleNumbers90(); // Fisher-Yates, thay cho sort(()=>Math.random()-0.5) bi lech
      const drawn = [];
      const drawnSet = new Set();
      const {data: playersAllStart} = await supabase.from('room_players').select('*').eq('room_id',roomId);
      const {data: roomData} = await supabase.from('rooms').select('*').eq('id',roomId).single();
      // DU BI vao trong luc dem nguoc: khong dua vao van nay (khong xet win/pot/sync)
      const players = excludeReserveFromGamePlayers(roomId, playersAllStart || []);
      // FIX SYNC DYNAMIC: chờ đủ TẤT CẢ máy trong phòng (động: 2 máy=>2, 3 máy=>3, 4 máy=>4...)
      const realPlayers = players.filter(p=>!p.is_bot);
      const gameState = {
        drawn,
        drawnSet,
        players,
        originalPlayers: [...players],
        roomData,
        allNumbers,
        currentIdx: 0,
        forfeitedPlayers:[],
        forfeitedAmount:0,
        clientAcks: new Set(),
        expectedAcks: Math.max(1, realPlayers.length),
        currentDrawIndex: -1,
        lastDrawTime: null,
        isDrawing: true,
        waitingForAcks: false,
        timeout: null,
        interval: null,
        syncCheckInterval: null,
        isPausedForReconnect: false,
        waitingForReconnect: false,
        audioSyncEnabled: true,
        audioMode: _resolveAudioMode(roomId, roomData)
      };
      console.log(`[GAME START] ${roomId} - ${realPlayers.length} players, expectedAcks=${gameState.expectedAcks}, audioSyncEnabled=true`);
      activeGames.set(roomId, gameState);
      // AUTO-KICK FIX: van bat dau -> xoa moc not-ready/offline cu (gieo luc dem nguoc / truoc van),
      // khong de moc cu het han ngay khi van vua xong roi kick oan.
      _resetAutoKickMarks(roomId);

      const drawNextWithSync = async ()=>{
        const game = activeGames.get(roomId);
        if(!game || !game.isDrawing) return;
        if(game.currentIdx >= 90){
          activeGames.delete(roomId);
          promoteReservePlayers(roomId, 'no_numbers_left');
          roomReadyStates.delete(roomId);
          broadcastPlayersWithReady(roomId);
          supabase.from('rooms').update({status:'finished', winner_id:null}).eq('id',roomId).then(()=>{}).catch(()=>{});
          io.to(roomId).emit('game-ended', {reason:'no numbers left'});
          io.to(roomId).emit('room-status', {status:'waiting'});
          return;
        }
        const num = pickNextNumberAvoidingBlocked(roomId, game);
        const audioVariant = getAudioVariantForNumber(num, game.currentIdx, roomId);
        game.drawn.push(num);
        game.drawnSet.add(num);
        game.currentIdx++;
        // Reset ack cho số mới, lưu index hiện tại - QUAN TRỌNG: chờ đủ TẤT CẢ máy trong phòng
        game.clientAcks.clear();
        game.currentDrawIndex = game.drawn.length - 1;
        game.lastDrawTime = Date.now();
        game.waitingForAcks = true;
        // Cập nhật expectedAcks động theo số người chơi thực tế CÒN LẠI trong phòng
        // Phòng có 2 máy thì chờ 2, 3 máy thì chờ 3, 4 máy thì chờ 4...
        try{
          const activeRealPlayers = game.players ? game.players.filter(p=>!p.is_bot).length : game.expectedAcks;
          // Trừ đi những người đã forfeited (đã rời)
          const forfeitedCount = game.forfeitedPlayers ? game.forfeitedPlayers.length : 0;
          const stillActive = Math.max(1, activeRealPlayers - 0); // giữ nguyên active, forfeited đã được xử lý ở player-left
          if(stillActive > 0) {
            if(stillActive !== game.expectedAcks){
              console.log(`[SYNC RESET] ${roomId} new draw #${game.currentDrawIndex} (num ${num}) - expectedAcks ${game.expectedAcks} -> ${stillActive} (active players)`);
            }
            game.expectedAcks = Math.max(1, stillActive);
          }
          console.log(`[DRAW] ${roomId} - Draw #${game.currentDrawIndex}: number ${num}, waiting for ${game.expectedAcks} players to finish audio`);
          // Thông báo cho clients biết đang chờ bao nhiêu máy
          io.to(roomId).emit('draw-started', {
            roomId,
            drawIndex: game.currentDrawIndex,
            number: num,
            expected: game.expectedAcks,
            drawn: [...game.drawn]
          });
        }catch(e){}

        await supabase.from('rooms').update({current_numbers: game.drawn}).eq('id',roomId);
        // Gửi full drawn để frontend đồng bộ ngay, không chờ audio
                const currentRoomAudioMode = game.audioMode || roomAudioModes.get(roomId) || DEFAULT_AUDIO_MODE;
        io.to(roomId).emit('number-drawn', {number:num, drawn: [...game.drawn], audioVariant, drawIndex: game.drawn.length-1, roomId, audioMode: currentRoomAudioMode});

        // ==== LOGIC WIN MỚI: SOLO HÒA NẾU CẢ NGƯỜI + BOT CÙNG WIN ====
        let winnersFound = [];
        let botWinners = [];
        for(const p of game.players){
          const _tickets = normalizePlayerTickets(p);
          for(let _ti=0; _ti<_tickets.length; _ti++){
            const winInfo = getWinningRowInfo(_tickets[_ti].ticket, game.drawnSet);
            if(!winInfo) continue;
            const _entry = {player: p, winInfo, ticketIndex: _ti, ticket: _tickets[_ti].ticket, ticketColor: _tickets[_ti].color};
            if(p.is_bot) botWinners.push(_entry);
            else winnersFound.push(_entry);
          }
        }
        // ==== WIN-LIMIT AM THAM: loc nguoi da win 3 van lien tuc ra khoi danh sach xet win ====
        // Khong emit gi them, khong toast. Nguoi bi chan van quay binh thuong, chi la neu ve ho du win
        // thi server coi nhu chua win va cho quay tiep de nguoi khac win. Neu cung so do co nguoi du dieu kien
        // win thi nguoi do win 1 minh, nguoi bi chan tinh la thua van do.
        let blockedWinnersFound = winnersFound.filter(w=> isWinBlocked(roomId, w.player.user_id));
        let eligibleWinnersFound = winnersFound.filter(w=> !isWinBlocked(roomId, w.player.user_id));
        // WIN-LIMIT MOI: khong prune / khong mo khoa som. Khoa chi tru khi 1 van ket thuc
        // (trong applyBingoWinToLimit / applyBotWinToLimit). O day chi giu filter win.
        // Chong ket: neu tat ca nguoi that trong phong deu dang bi chan thi cho ho win binh thuong
        {
          const _realInGame = (game.players||[]).filter(p=>!p.is_bot);
          const _hasEligibleReal = _realInGame.some(p=> !isWinBlocked(roomId, p.user_id));
          if(blockedWinnersFound.length>0 && !_hasEligibleReal){
            eligibleWinnersFound = winnersFound;
            blockedWinnersFound = [];
          }
        }
        // Tu day tro xuong, winnersFound = chi nhung nguoi DU DIEU KIEN win (da loc nguoi bi chan)
        if(blockedWinnersFound.length>0) console.log(`[WIN-LIMIT SKIP] ${roomId} - draw #${game.currentDrawIndex} num ${num}: blocked winners skipped: ${blockedWinnersFound.map(w=>w.player.user_id).join(',')}, eligible: ${eligibleWinnersFound.map(w=>w.player.user_id).join(',')}`);
        winnersFound = eligibleWinnersFound;
        const isSoloRoom = roomId && roomId.startsWith('SOLO-');

        // === TRƯỜNG HỢP HÒA: SOLO mà cả người thật + bot cùng trúng 1 số ===
        if(isSoloRoom && winnersFound.length>0 && botWinners.length>0){
          console.log(`[DRAW - SOLO TIE] ${roomId} - Both real and bot win with number ${num}: real=${winnersFound.map(w=>w.player.user_id).join(',')} bot=${botWinners.map(w=>w.player.username).join(',')}`);
          game.isDrawing = false;
          game.pendingWin = null;
          game.waitingForAcks = true;

          io.to(roomId).emit('win-pending', {
            roomId,
            winningNumber: num,
            isDraw: true,
            winners: winnersFound.map(w=>({user_id:w.player.user_id, username:w.player.username})),
            botWinners: botWinners.map(w=>({username:w.player.username})),
            drawIndex: game.drawn.length - 1,
            message: `Hòa! Bạn và bot cùng thắng với số ${num}, đang chờ hoàn tất...`
          });

          let waitedForWin = 0;
          const winCheckInterval = 300;
          const maxWinWait = 15000;
          const checkWinSync = setInterval(async ()=>{
            waitedForWin += winCheckInterval;
            const got = game.clientAcks.size;
            const expected = Math.max(1, game.expectedAcks || 1);
            const allAcked = got >= expected;
            const timedOut = waitedForWin >= maxWinWait;
            if(allAcked || timedOut){
              clearInterval(checkWinSync);
              if(game.timeout) clearTimeout(game.timeout);
              const bet = roomData.bet_amount;
              // Hòa SOLO + MULTI-VE: ve thang thi hoa (hoan), ve thua thi van mat bet. VD: 2 ve, 1 ve thang hoa + 1 ve thua -> mat 1x bet.
              console.log(`[DRAW REFUND] ${roomId} - Refunding ${bet} to ${winnersFound.length} winning tickets`);
              const _tieByUser = {};
              for(const _w of winnersFound){ if(!_tieByUser[_w.player.user_id]) _tieByUser[_w.player.user_id]={player:_w.player, winCount:0}; _tieByUser[_w.player.user_id].winCount++; }
              for(const _uid of Object.keys(_tieByUser)){
                const _tp = _tieByUser[_uid];
                const _totalTicketsTie = getTicketCountForPlayer(_tp.player);
                const _loseCountTie = Math.max(_totalTicketsTie - _tp.winCount, 0);
                const prof = await getProfileById(_tp.player.user_id);
                if(prof){
                  if(_loseCountTie>0){
                    const _loseAmt = _loseCountTie * bet;
                    if(_tp.player.is_demo) await supabase.from('profiles').update({demo_balance: Math.max(0,(prof.demo_balance||0)-_loseAmt)}).eq('id', _tp.player.user_id);
                    else await supabase.from('profiles').update({balance: (prof.balance||0)-_loseAmt, total_wagered: (prof.total_wagered||0)+_loseAmt}).eq('id', _tp.player.user_id);
                    await supabase.from('transactions').insert([{user_id: _tp.player.user_id, type:'lose', amount: -_loseAmt, room_id: roomId, description: `Hòa với bot số ${num} - ${_loseCountTie} vé thua mất ${_loseAmt}, ${_tp.winCount} vé hòa hoàn cược`}]);
                  } else {
                    await supabase.from('transactions').insert([{user_id: _tp.player.user_id, type:'draw_refund', amount: 0, room_id: roomId, description: `Hòa với bot số ${num} - hoàn cược ${bet} x ${_tp.winCount} vé`}]);
                  }
                }
              }
              await supabase.from('rooms').update({status:'finished', winner_id: null}).eq('id',roomId);
              activeGames.delete(roomId);
              promoteReservePlayers(roomId, 'solo_tie');
              roomReadyStates.delete(roomId);
              // Dong bo lai badge san sang cho ca phong (sau van, ai cung ve chua san sang)
              broadcastPlayersWithReady(roomId);
              io.to(roomId).emit('game-draw', {
                number: num,
                drawn: [...game.drawn],
                winners: winnersFound.map(w=>w.player),
                botWinners: botWinners.map(w=>w.player),
                reason: 'draw_both_win',
                message: `Hòa! Bạn và bot cùng thắng với số ${num}`,
                betRefunded: bet,
                isDraw: true
              });
              // DELAY: doi het thong bao hoa (10.5s) roi moi cho phep restart - neu gui ngay, client se auto-ready/start khi banner van hien.
              setTimeout(()=>{
                io.to(roomId).emit('game-finished-can-restart', {
                  roomId,
                  canRestart: true,
                  isDraw: true,
                  message: `Hòa! Cùng thắng số ${num} - tiền cược được hoàn lại`
                });
                io.to(roomId).emit('room-status', {status:'waiting'});
              }, WINNER_ANNOUNCE_MS);
            }
          }, winCheckInterval);
          return;
        }

        // Nếu không hòa, tiếp tục logic cũ nhưng đã tính đủ botWinners
        // (winnersFound và botWinners đã được tính ở trên)


        // Nếu có người thắng (thật)
        if(winnersFound.length>0){
          // CÓ NGƯỜI THẮNG - CHIA ĐỀU POT
          console.log(`[WIN DETECTED - MULTI] ${roomId} - ${winnersFound.length} winners with number ${num}: ${winnersFound.map(w=>w.player.user_id).join(', ')}`);
          game.isDrawing = false;
          game.pendingWin = {
            winners: winnersFound,
            winningNumber: num,
            drawn: [...game.drawn],
            roomData,
            drawIndex: game.drawn.length - 1
          };
          game.waitingForAcks = true;
          
          io.to(roomId).emit('win-pending', {
            roomId,
            winningNumber: num,
            winnerId: winnersFound[0].player.user_id,
            winners: winnersFound.map(w=>({user_id:w.player.user_id, username:w.player.username, ticketIndex:w.ticketIndex})),
            drawIndex: game.drawn.length - 1,
            message: winnersFound.length>1 ? `Có ${winnersFound.length} người cùng thắng với số ${num}, chờ tất cả máy quay xong...` : `Có người thắng với số ${num}, chờ tất cả máy quay xong...`
          });

          let waitedForWin = 0;
          const winCheckInterval = 300;
          const maxWinWait = 15000;
          
          const checkWinSync = setInterval(async ()=>{
            waitedForWin += winCheckInterval;
            const got = game.clientAcks.size;
            const expected = Math.max(1, game.expectedAcks || 1);
            const allAcked = got >= expected;
            const timedOut = waitedForWin >= maxWinWait;

            if(waitedForWin % 1500 < winCheckInterval){
              console.log(`[WIN SYNC WAIT] ${roomId} - Winning number ${num} - Got ${got}/${expected} acks, waited ${waitedForWin}ms`);
              io.to(roomId).emit('sync-waiting', {
                roomId,
                drawIndex: game.currentDrawIndex,
                number: num,
                got,
                expected,
                waited: waitedForWin,
                need: expected - got,
                isWinningNumber: true,
                message: `Số thắng ${num} - đang chờ ${expected - got} máy quay xong`
              });
            }

            if(allAcked || timedOut){
              clearInterval(checkWinSync);
              if(timedOut){
                console.log(`[WIN SYNC TIMEOUT] ${roomId} - Only ${got}/${expected} acks for winning number ${num} after ${waitedForWin}ms, forcing game-won`);
              } else {
                console.log(`[WIN SYNC OK] ${roomId} - All ${got}/${expected} clients finished winning number ${num}, now emitting game-won`);
              }

              if(game.timeout) clearTimeout(game.timeout);
              
              const bet = roomData.bet_amount;
              const feePercent = roomData.fee_percent;
              // MULTI-VE: pot tinh theo TONG SO VE, khong phai so nguoi. VD: phong 5000, A 2 ve + B 1 ve = 3 ve = 15000 pot.
              // Ve nao win tinh win, ve nao thua tinh thua - ke ca 1 nguoi co ca ve win lan ve thua.
              const _forfeitedTickets = (game.forfeitedPlayers||[]).reduce((s,fp)=> s + (fp.ticketCount||1), 0);
              // SOLO FIX: pot phai tinh ca ve BOT thua. Truoc day filter !is_bot nen solo 1 nguoi thang:
              // totalTickets=1, losers=0, share=0 -> thang khong cong tien, trong khi bot thang van tru du.
              // Phong thuong khong co bot nen khong anh huong. Bot khong co balance, chi gop vao pot ao.
              const _activeTickets = getTotalTicketsForPlayers(game.players);
              const _origTickets = game.originalPlayers ? getTotalTicketsForPlayers(game.originalPlayers) : _activeTickets;
              const totalTicketsForPot = Math.max(_activeTickets + _forfeitedTickets, _origTickets);
              const totalPlayersForPot = totalTicketsForPot; // giu ten cu cho log / emit, nhung gia tri la so VE
              const totalPot = totalTicketsForPot * bet;
              const winningTicketCount = winnersFound.length;
              const losersCountMulti = Math.max(totalTicketsForPot - winningTicketCount, 0);
              const losersPotMulti = losersCountMulti * bet;
              const fee = Math.floor(losersPotMulti * feePercent / 100);
              const netPot = losersPotMulti - fee;
              // CHIA DEU tien thua (sau phi) cho tung VE thang (khong phai tung nguoi). 1 nguoi thang 2 ve -> nhan 2 phan.
              const share = winningTicketCount > 0 ? Math.floor(netPot / winningTicketCount) : 0;
              let remainder = netPot - share * winningTicketCount;
              // Map: userId -> {winTicketCount, winAmount, loseTicketCount}
              const _winByUser = {};
              winnersFound.forEach((w, idx)=>{ const uid=w.player.user_id; if(!_winByUser[uid]) _winByUser[uid]={player:w.player, winCount:0, winAmount:0}; _winByUser[uid].winCount++; _winByUser[uid].winAmount += share + (idx===0 ? remainder : 0); });
              const _loseByUser = {};
              for(const pl of game.players){ if(pl.is_bot) continue; const _tot=getTicketCountForPlayer(pl); const _w=_winByUser[pl.user_id]?.winCount||0; _loseByUser[pl.user_id]={player:pl, loseCount: Math.max(_tot-_w,0)}; }

              console.log(`[POT SPLIT FIXED X2] ${roomId} - totalPot=${totalPot} losersCount=${losersCountMulti} losersPot=${losersPotMulti} fee=${fee} net=${netPot} winners=${winnersFound.length} share=${share} remainder=${remainder} (ĐÚNG: 2 người 2k phí 6% => 1880)`);

              // Tru tien cho tung VE THUA (ke ca ve thua cua nguoi co ve thang). VD: 5000, 2 ve thua ca 2 -> mat 10000.
              for(const pl of game.players){
                if(pl.is_bot) continue;
                const alreadyForfeited = game.forfeitedPlayers && game.forfeitedPlayers.some(fp => fp.user_id === pl.user_id);
                if(alreadyForfeited) continue;
                const _loseCnt = (_loseByUser[pl.user_id]||{loseCount:0}).loseCount;
                if(_loseCnt<=0) continue;
                const _loseAmt = _loseCnt * bet;
                const prof = await getProfileById(pl.user_id);
                if(!prof) continue;
                const isDemoPlayer = pl.is_demo;
                if(isDemoPlayer){
                  const newDemo = Math.max(0, (prof.demo_balance || 0) - _loseAmt);
                  await supabase.from('profiles').update({ demo_balance: newDemo }).eq('id', pl.user_id);
                  await supabase.from('transactions').insert([{user_id: pl.user_id, type:'lose_demo', amount: -_loseAmt, room_id:roomId, description: `Thua ${_loseAmt} demo (${_loseCnt} vé x ${bet}) - chia pot cho ${winningTicketCount} vé thắng`}]);
                } else {
                  const newBal = (prof.balance || 0) - _loseAmt;
                  await supabase.from('profiles').update({ balance: newBal, total_wagered: (prof.total_wagered || 0) + _loseAmt }).eq('id', pl.user_id);
                  await supabase.from('transactions').insert([{user_id: pl.user_id, type:'lose', amount: -_loseAmt, room_id:roomId, description: `Thua ${_loseAmt} (${_loseCnt} vé x ${bet}) - chia pot cho ${winningTicketCount} vé thắng`}]);
                }
              }

              // Cong tien cho tung nguoi thang, gop theo so VE thang cua ho (2 ve thang -> 2 phan).
              for(const _uid of Object.keys(_winByUser)){
                const _entry = _winByUser[_uid];
                const p = _entry.player;
                const amount = _entry.winAmount;
                const winnerProf = await getProfileById(p.user_id);
                if(winnerProf){
                  const isDemoWinner = p.is_demo;
                  if(isDemoWinner){
                    const newDemo = (winnerProf.demo_balance || 0) + amount;
                    await supabase.from('profiles').update({ demo_balance: newDemo }).eq('id', p.user_id);
                    await supabase.from('transactions').insert([{user_id: p.user_id, type:'win_demo', amount: amount, room_id:roomId, description: `Thắng ${amount} demo - ${_entry.winCount} vé thắng x ${share} (chia đều ${winningTicketCount} vé cùng thắng số ${num})`}]);
                  } else {
                    await supabase.from('profiles').update({ balance: (winnerProf.balance || 0) + amount, total_wagered: (winnerProf.total_wagered || 0) + bet * _entry.winCount }).eq('id', p.user_id);
                    await supabase.from('transactions').insert([{user_id: p.user_id, type:'win', amount: amount, room_id:roomId, description: `Thắng ${amount} - ${_entry.winCount} vé thắng x ${share} (chia đều ${winningTicketCount} vé cùng thắng số ${num})`}]);
                  }
                }
              }

              // WIN-LIMIT MOI: cap nhat streak / tru 1 van khoa sau khi da chia pot xong, khong emit gi them.
              // Nguoi bi khoa tu truoc van nay duoc tru 1 van khoa o trong applyBingoWinToLimit,
              // du van nay co nguoi khac win. KHONG mo khoa som.
              try{ applyBingoWinToLimit(roomId, [...new Set(winnersFound.map(w=>w.player.user_id))], (game.players||[]).filter(p=>!p.is_bot).map(p=>p.user_id)); }catch(e){ console.log('[WIN-LIMIT] apply error', e.message); }
              await supabase.from('rooms').update({status:'finished', winner_id: winnersFound[0].player.user_id || null}).eq('id',roomId);
              
              activeGames.delete(roomId);
              promoteReservePlayers(roomId, 'bingo_win');
              roomReadyStates.delete(roomId);
              // Dong bo lai badge san sang cho ca phong (sau van, ai cung ve chua san sang)
              broadcastPlayersWithReady(roomId);
              
              io.to(roomId).emit('game-won', {
                winners: winnersFound.map(w=>({...w.player, ticketIndex: w.ticketIndex, ticket: w.ticket, ticketColor: w.ticketColor, winInfo: w.winInfo})),
                winnersByTicket: winnersFound.map(w=>({user_id:w.player.user_id, username:w.player.username, ticketIndex:w.ticketIndex, winInfo:w.winInfo})),
                winner: winnersFound[0].player,
                number: num, 
                drawn: [...game.drawn], 
                winningRow: winnersFound[0].winInfo.row, 
                winningNumbers: winnersFound[0].winInfo.numbers, 
                winAmount: share, 
                share,
                sharePerTicket: share,
                fee, 
                totalPot, 
                totalTickets: totalTicketsForPot,
                netPot,
                reason:'bingo', 
                forfeitedAmount: game.forfeitedAmount || 0, 
                isDemoWin: winnersFound[0].player.is_demo,
                finalSpinCompleted: true,
                winnersCount: winnersFound.length,
                winningTicketCount: winningTicketCount
              });

              // DELAY: doi het banner ten nguoi thang (10.5s) roi moi cho phep restart.
              setTimeout(()=>{
                io.to(roomId).emit('game-finished-can-restart', {
                  roomId,
                  canRestart: true,
                  message: winnersFound.length>1 ? `Có ${winnersFound.length} người cùng thắng, pot chia đều!` : 'Ván kết thúc, có thể bắt đầu lại'
                });
                io.to(roomId).emit('room-status', {status:'waiting'});
              }, WINNER_ANNOUNCE_MS);
            }
          }, winCheckInterval);
          
          return;
        }

        // Nếu chỉ có bot thắng (không có người thật thắng)
        // WIN-LIMIT: neu chi co nguoi BI CHAN win thi khong cho bot win, cu quay tiep (roi xuong duoi cho audio xong roi quay so tiep)
        if(botWinners.length>0 && winnersFound.length===0 && blockedWinnersFound.length===0){
          let winnerFound = botWinners[0].player;
          let winnerInfo = botWinners[0].winInfo;

          // CÓ NGƯỜI THẮNG - KHÔNG DỪNG NGAY, CHỜ TẤT CẢ MÁY QUAY XONG SỐ CUỐI
          const p = winnerFound;
          const winInfo = winnerInfo;
          console.log(`[WIN DETECTED] ${roomId} - Player ${p.user_id} wins with number ${num}, waiting for all clients to finish final spin...`);
          
          // Đánh dấu đang chờ win - dừng quay tiếp nhưng chưa xóa game
          game.isDrawing = false;
          game.pendingWin = {
            player: p,
            winInfo,
            winningNumber: num,
            drawn: [...game.drawn],
            roomData,
            drawIndex: game.drawn.length - 1
          };
          game.waitingForAcks = true;
          
          // Gửi thông báo có người thắng nhưng chưa kết thúc, yêu cầu các máy hoàn tất vòng quay
          io.to(roomId).emit('win-pending', {
            roomId,
            winningNumber: num,
            winnerId: p.user_id,
            drawIndex: game.drawn.length - 1,
            message: `Có người thắng với số ${num}, chờ tất cả máy quay xong...`
          });

          // Chờ tất cả máy báo đã quay xong số win (client-audio-done) rồi mới xử lý thắng thua
          let waitedForWin = 0;
          const winCheckInterval = 300;
          const maxWinWait = 15000; // tối đa 15s chờ tất cả máy quay xong số cuối
          
          const checkWinSync = setInterval(async ()=>{
            waitedForWin += winCheckInterval;
            const got = game.clientAcks.size;
            const expected = Math.max(1, game.expectedAcks || 1);
            const allAcked = got >= expected;
            const timedOut = waitedForWin >= maxWinWait;

            if(waitedForWin % 1500 < winCheckInterval){
              console.log(`[WIN SYNC WAIT] ${roomId} - Winning number ${num} - Got ${got}/${expected} acks, waited ${waitedForWin}ms`);
              io.to(roomId).emit('sync-waiting', {
                roomId,
                drawIndex: game.currentDrawIndex,
                number: num,
                got,
                expected,
                waited: waitedForWin,
                need: expected - got,
                isWinningNumber: true,
                message: `Số thắng ${num} - đang chờ ${expected - got} máy quay xong`
              });
            }

            if(allAcked || timedOut){
              clearInterval(checkWinSync);
              if(timedOut){
                console.log(`[WIN SYNC TIMEOUT] ${roomId} - Only ${got}/${expected} acks for winning number ${num} after ${waitedForWin}ms, forcing game-won`);
              } else {
                console.log(`[WIN SYNC OK] ${roomId} - All ${got}/${expected} clients finished winning number ${num}, now emitting game-won`);
              }

              // Bây giờ mới xử lý tiền và emit game-won
              if(game.timeout) clearTimeout(game.timeout);
              
              const bet = roomData.bet_amount;
              const feePercent = roomData.fee_percent;
              // BOT WIN + MULTI-VE: moi ve that deu thua, tru theo so ve. VD: A 2 ve + B 1 ve, bot thang -> A mat 2x bet, B mat 1x bet.
              const _forfeitedTicketsBot = (game.forfeitedPlayers||[]).reduce((s,fp)=> s + (fp.ticketCount||1), 0);
              const _activeTicketsBot = getTotalTicketsForPlayers(game.players.filter(pl=>!pl.is_bot));
              const _origTicketsBot = game.originalPlayers ? getTotalTicketsForPlayers(game.originalPlayers.filter(pl=>!pl.is_bot)) : _activeTicketsBot;
              const totalPlayersForPot = Math.max(_activeTicketsBot + _forfeitedTicketsBot, _origTicketsBot);
              const totalPot = totalPlayersForPot * bet;
              const losersCountSingle = Math.max(totalPlayersForPot - 0, 0);
              const losersPotSingle = losersCountSingle * bet;
              const fee = Math.floor(losersPotSingle * feePercent / 100);
              const winAmount = losersPotSingle - fee;
              
              const isBotWinner = p.is_bot;
              const isDemoWinnerEarly = p.is_demo;
              
              // BOT THẮNG: trừ tiền tất cả người chơi thật (như thua người thật)
              if(isBotWinner){
                console.log(`[BOT WIN] ${roomId} - Bot ${p.bot_name} wins! Deducting ${bet} from all real players`);
                for(const pl of game.players){
                  if(pl.is_bot) continue;
                  const alreadyForfeited = game.forfeitedPlayers && game.forfeitedPlayers.some(fp => fp.user_id === pl.user_id);
                  if(alreadyForfeited) continue;
                  const _cntBot = getTicketCountForPlayer(pl);
                  const _amtBot = _cntBot * bet;
                  const prof = await getProfileById(pl.user_id);
                  if(!prof) continue;
                  const isDemoPlayer = pl.is_demo;
                  if(isDemoPlayer){
                    const newDemo = Math.max(0, (prof.demo_balance || 0) - _amtBot);
                    await supabase.from('profiles').update({ demo_balance: newDemo }).eq('id', pl.user_id);
                    await supabase.from('transactions').insert([{user_id: pl.user_id, type:'lose_demo', amount: -_amtBot, room_id:roomId, description: `Thua ${_amtBot} demo (${_cntBot} vé x ${bet}) - bot ${p.bot_name} thắng`}]);
                  } else {
                    const newBal = (prof.balance || 0) - _amtBot;
                    await supabase.from('profiles').update({ balance: newBal, total_wagered: (prof.total_wagered || 0) + _amtBot }).eq('id', pl.user_id);
                    await supabase.from('transactions').insert([{user_id: pl.user_id, type:'lose', amount: -_amtBot, room_id:roomId, description: `Thua ${_amtBot} (${_cntBot} vé x ${bet}) - bot ${p.bot_name} thắng`}]);
                  }
                }
                // Bot thắng thì pot thuộc về nhà (hoặc không ai), chỉ tính fee
                // Vẫn emit game-won để client hiển thị bot thắng
              }
              
              if(!isDemoWinnerEarly && !isBotWinner){
                for(const pl of game.players){
                  if(pl.is_bot) continue;
                  if(pl.id === p.id) continue;
                  const alreadyForfeited = game.forfeitedPlayers && game.forfeitedPlayers.some(fp => fp.user_id === pl.user_id);
                  if(alreadyForfeited) continue;
                  const prof = await getProfileById(pl.user_id);
                  if(!prof) continue;
                  const isDemoPlayer = pl.is_demo;
                  if(isDemoPlayer){
                    const newDemo = Math.max(0, (prof.demo_balance || 0) - bet);
                    await supabase.from('profiles').update({
                      demo_balance: newDemo
                    }).eq('id', pl.user_id); // FIX demo không tính wager
                    await supabase.from('transactions').insert([{user_id: pl.user_id, type:'lose_demo', amount: -bet, room_id:roomId, description: `Thua ${bet} demo`}]);
                  } else {
                    const newBal = (prof.balance || 0) - bet;
                    await supabase.from('profiles').update({
                      balance: newBal,
                      total_wagered: (prof.total_wagered || 0) + bet
                    }).eq('id', pl.user_id);
                    await supabase.from('transactions').insert([{user_id: pl.user_id, type:'lose', amount: -bet, room_id:roomId}]);
                  }
                }
              }
              const winnerProf = await getProfileById(p.user_id);
              if(winnerProf){
                const isDemoWinner = p.is_demo;
                if(isDemoWinner){
                  for(const pl of game.players){
                    if(pl.is_bot) continue;
                    if(pl.id === p.id) continue;
                    const alreadyForfeited = game.forfeitedPlayers && game.forfeitedPlayers.some(fp => fp.user_id === pl.user_id);
                    if(alreadyForfeited) continue;
                    const prof = await getProfileById(pl.user_id);
                    if(!prof) continue;
                    const demoBal = prof.demo_balance || 0;
                    if(demoBal > 0){
                      const deduct = Math.min(demoBal, bet);
                      const newDemo = Math.max(0, demoBal - deduct);
                      await supabase.from('profiles').update({
                        demo_balance: newDemo
                      }).eq('id', pl.user_id); // FIX demo không tính wager
                      await supabase.from('transactions').insert([{user_id: pl.user_id, type:'lose_demo', amount: -deduct, room_id:roomId, description: `Thua ${deduct} demo (thua người chơi demo)`}]);
                    } else {
                      // FIX: winner demo, loser không có demo thì không trừ và không tính wager
                    }
                  }
                  const newDemo = (winnerProf.demo_balance || 0) + winAmount;
                  await supabase.from('profiles').update({
                    demo_balance: newDemo
                  }).eq('id', p.user_id); // FIX demo không tính wager
                  await supabase.from('transactions').insert([{user_id: p.user_id, type:'win_demo', amount: winAmount, room_id:roomId, description: `Thắng ${winAmount} demo - người thua chỉ mất demo (nếu có)`}]);
                } else {
                  let demoPortion = 0;
                  let realPortion = winAmount;
                  if(game.forfeitedPlayers){
                    for(const fp of game.forfeitedPlayers){
                      const fpPlayer = game.originalPlayers.find(op => op.user_id === fp.user_id);
                      if(fpPlayer && fpPlayer.is_demo) demoPortion += bet;
                    }
                  }
                  for(const pl of game.players){
                    if(pl.is_bot || pl.id === p.id) continue;
                    if(pl.is_demo) demoPortion += bet;
                  }
                  realPortion = winAmount - demoPortion;
                  if(demoPortion > 0 && realPortion > 0){
                    await supabase.from('profiles').update({
                      balance: (winnerProf.balance || 0) + realPortion,
                      demo_balance: (winnerProf.demo_balance || 0) + demoPortion,
                      total_wagered: (winnerProf.total_wagered || 0) + bet
                    }).eq('id', p.user_id);
                    await supabase.from('transactions').insert([
                      {user_id: p.user_id, type:'win', amount: realPortion, room_id:roomId, description: `Thắng ${realPortion} thật + ${demoPortion} demo`},
                      {user_id: p.user_id, type:'win_demo', amount: demoPortion, room_id:roomId, description: `Thắng ${demoPortion} demo từ người chơi demo`}
                    ]);
                  } else {
                    await supabase.from('profiles').update({
                      balance: (winnerProf.balance || 0) + winAmount,
                      total_wagered: (winnerProf.total_wagered || 0) + bet
                    }).eq('id', p.user_id);
                    await supabase.from('transactions').insert([{user_id: p.user_id, type:'win', amount: winAmount, room_id:roomId}]);
                  }
                }
              }
              // WIN-LIMIT AM THAM: bot win -> tat ca nguoi that thua van nay nen reset streak (nguoi bi chan van giu chan)
              try{ applyBotWinToLimit(roomId, (game.players||[]).filter(pl=>!pl.is_bot).map(pl=>pl.user_id)); }catch(e){ console.log('[WIN-LIMIT] bot apply error', e.message); }
              await supabase.from('rooms').update({status:'finished', winner_id: p.user_id || null}).eq('id',roomId);
              
              // Xóa game sau khi đã chờ xong
              activeGames.delete(roomId);
              promoteReservePlayers(roomId, 'bot_win');
              roomReadyStates.delete(roomId);
              broadcastPlayersWithReady(roomId);
              
              // Emit game-won - lúc này tất cả máy đã quay xong số cuối
              io.to(roomId).emit('game-won', {
                winner: p, 
                number: num, 
                drawn: [...game.drawn], 
                winningRow: winInfo.row, 
                winningNumbers: winInfo.numbers, 
                winAmount, 
                fee, 
                totalPot, totalTickets: totalPlayersForPot, 
                reason:'bingo', 
                forfeitedAmount: game.forfeitedAmount || 0, 
                isDemoWin: p.is_demo,
                finalSpinCompleted: true
              });

              // DELAY: doi het banner ten nguoi thang (10.5s) roi moi cho phep restart.
              setTimeout(()=>{
                io.to(roomId).emit('game-finished-can-restart', {
                  roomId,
                  canRestart: true,
                  message: 'Ván kết thúc, có thể bắt đầu lại'
                });
                io.to(roomId).emit('room-status', {status:'waiting'});
              }, WINNER_ANNOUNCE_MS);
            }
          }, winCheckInterval);
          
          return; // Dừng drawNext, chờ sync win
        }

        // Nếu chưa ai thắng, CHỜ ĐỦ TẤT CẢ MÁY trong phòng báo audio xong mới quay tiếp
        // Cơ chế động: phòng có bao nhiêu máy chơi thì chờ đủ bấy nhiêu máy (2 máy=>2, 3 máy=>3, 5 máy=>5...)
        // FIX SMART TIMEOUT: Nhạc Lô Tô ~30s, Giọng đọc ~2.5s
        let waited = 0;
        const checkInterval = 300;
        const audioModeForTimeout = game.audioMode || roomAudioModes.get(roomId) || DEFAULT_AUDIO_MODE;
        const isMusicMode = audioModeForTimeout === "MUSIC";
        const maxWaitTime = isMusicMode ? 45000 : 12000; // MUSIC: 45s, VOICE: 12s
        const expectedPlayers = ()=> {
          try{
            // FIX: dùng expectedAcks đã được cập nhật động khi có người rời phòng (leave-room / disconnect)
            // game.players đã được cập nhật trong leave-room, nên nếu còn lệch thì đồng bộ lại
            if(game.players){
              const currentReal = game.players.filter(p=>!p.is_bot).length;
              if(currentReal > 0 && currentReal !== game.expectedAcks){
                console.log(`[SYNC UPDATE] ${roomId} expectedAcks ${game.expectedAcks} -> ${currentReal} (from game.players)`);
                game.expectedAcks = Math.max(1, currentReal);
              }
            }
            return Math.max(1, game.expectedAcks || 1);
          }catch(e){
            return Math.max(1, game.expectedAcks || 1);
          }
        };
        
        const checkSync = setInterval(()=>{
          if(game.isPausedForReconnect){
            return;
          }
          game.syncCheckInterval = checkSync;
          waited += checkInterval;
          const got = game.clientAcks.size;
          const expected = expectedPlayers();
          const allAcked = got >= expected;
          const timedOut = waited >= maxWaitTime;
          
          // Log mỗi 1.5s để debug
          if(waited % 1500 < checkInterval){
            console.log(`[SYNC WAIT] ${roomId} - Draw #${game.currentDrawIndex} (${game.drawn[game.drawn.length-1]}) [${audioModeForTimeout}] - Got ${got}/${expected} audio-done acks, waited ${waited}ms/${maxWaitTime}ms, need ${expected - got} more`);
            // Gửi trạng thái chờ cho clients để hiển thị
            io.to(roomId).emit('sync-waiting', {
              roomId,
              drawIndex: game.currentDrawIndex,
              number: game.drawn[game.drawn.length-1],
              got,
              expected,
              waited,
              need: expected - got
            });
          }
          
          if(allAcked){
            clearInterval(checkSync);
            if(game.syncCheckInterval){ clearInterval(game.syncCheckInterval); game.syncCheckInterval=null; }
            console.log(`[SYNC OK] ${roomId} - All ${got}/${expected} players reported audio done for draw #${game.currentDrawIndex}, drawing next in 1.2s`);
            io.to(roomId).emit('sync-complete', {
              roomId,
              drawIndex: game.currentDrawIndex,
              got,
              expected
            });
            game.waitingForAcks = false;
            game.timeout = setTimeout(drawNextWithSync, 1200);
          } else if(timedOut){
            // Timeout an toàn: nếu 1 máy disconnect, vẫn cho tiếp tục
            clearInterval(checkSync);
            if(game.syncCheckInterval){ clearInterval(game.syncCheckInterval); game.syncCheckInterval=null; }
            console.log(`[SYNC TIMEOUT] ${roomId} - Only ${got}/${expected} acks after ${waited}ms for draw #${game.currentDrawIndex}, forcing next draw (maybe player disconnected)`);
            io.to(roomId).emit('sync-timeout', {
              roomId,
              drawIndex: game.currentDrawIndex,
              got,
              expected,
              waited
            });
            game.waitingForAcks = false;
            game.timeout = setTimeout(drawNextWithSync, 1200);
          }
        }, checkInterval);
      };
      gameState.drawNext = drawNextWithSync;
      gameState.resumeDraw = drawNextWithSync;

      drawNextWithSync();

    }, 4000);
  });

  // ===== DYNAMIC SYNC HANDLERS: chờ đủ TẤT CẢ máy trong phòng (không cố định 2) =====
  // Phòng có bao nhiêu máy chơi thì chờ đủ bấy nhiêu máy: 2 máy=>2, 3 máy=>3, 4 máy=>4...
  socket.on('client-audio-done', ({roomId, userId, drawIndex, timestamp})=>{
    const game = activeGames.get(roomId);
    if(!game) return;
    if(isReservePlayer(roomId, userId)) return; // du bi khong tinh ack sync
    if(!game.waitingForAcks){
      return;
    }
    if(typeof drawIndex === 'number' && drawIndex !== -1 && game.currentDrawIndex !== -1 && drawIndex !== game.currentDrawIndex){
      console.log(`[ACK IGNORED] ${roomId} client ${userId} ack for old drawIndex ${drawIndex}, current is ${game.currentDrawIndex}`);
      return;
    }
    const id = userId || socket.id;
    if(!game.clientAcks.has(id)){
      game.clientAcks.add(id);
      const got = game.clientAcks.size;
      const expected = game.expectedAcks;
      console.log(`[AUDIO DONE] ${roomId} - Player ${id} finished audio for draw #${game.currentDrawIndex} (number ${game.drawn[game.drawn.length-1]}), total ${got}/${expected} - Need ${expected - got} more`);
      io.to(roomId).emit('player-audio-done', {
        roomId,
        userId: id,
        drawIndex: game.currentDrawIndex,
        number: game.drawn[game.drawn.length-1],
        got,
        expected,
        need: expected - got,
        allDone: got >= expected
      });
      // Nếu đã đủ tất cả máy, log ngay
      if(got >= expected){
        console.log(`[ALL DONE] ${roomId} - Got all ${got}/${expected} audio-done acks for draw #${game.currentDrawIndex}, will draw next soon`);
      }
    } else {
      console.log(`[DUPLICATE ACK] ${roomId} - Player ${id} already acked for draw #${game.currentDrawIndex}`);
    }
  });
  socket.on('client-ready-for-next', ({roomId, userId})=>{
    const game = activeGames.get(roomId);
    if(!game) return;
    if(isReservePlayer(roomId, userId)) return; // du bi khong tinh ack sync
    if(!game.waitingForAcks) return;
    const id = userId || socket.id;
    if(!game.clientAcks.has(id)){
      game.clientAcks.add(id);
      const got = game.clientAcks.size;
      const expected = game.expectedAcks;
      console.log(`[READY FOR NEXT] ${roomId} - Player ${id} ready, total ${got}/${expected} - Need ${expected - got} more`);
      io.to(roomId).emit('player-audio-done', {
        roomId,
        userId: id,
        drawIndex: game.currentDrawIndex,
        number: game.drawn[game.drawn.length-1],
        got,
        expected,
        need: expected - got,
        allDone: got >= expected
      });
    }
  });
  
  // ===== AUDIO MODE SYNC: chỉ chủ phòng mới được đổi =====
  socket.on('change-audio-mode', ({roomId, mode, userId})=>{
    try{
      if(!roomId || !mode) return;
      if(mode !== 'MUSIC' && mode !== 'VOICE') return; // chi nhan 2 mode hop le
      // Check host
      const hostId = roomHosts.get(roomId);
      // Try get from DB if not in cache
      supabase.from('rooms').select('host_id').eq('id', roomId).single().then(({data})=>{
        const realHostId = data ? data.host_id : hostId;
        if(realHostId && userId && realHostId !== userId){
          console.log(`[AUDIO BLOCKED] ${roomId} - ${userId} not host (${realHostId}) tried to change audio`);
          socket.emit('error', 'Chỉ chủ phòng mới được đổi chế độ âm thanh');
          return;
        }
        console.log(`[AUDIO MODE CHANGE] ${roomId} - Host ${userId} changed mode to ${mode}`);
        roomAudioModes.set(roomId, mode);
        // Persist lua chon cua host xuong DB (neu bang rooms co cot audio_mode) de deploy lai khong mat.
        // Neu cot chua co thi update loi -> catch bo qua, RAM van dung.
        supabase.from('rooms').update({audio_mode: mode}).eq('id', roomId).then(()=>{}).catch(()=>{});
        const game = activeGames.get(roomId);
        if(game) game.audioMode = mode;
        io.to(roomId).emit('audio-mode-changed', {roomId, mode, userId});
      }).catch(()=>{
        // fallback if DB check fails
        if(hostId && userId && hostId !== userId){
          console.log(`[AUDIO BLOCKED] ${roomId} - ${userId} not host (${hostId})`);
          return socket.emit('error', 'Chỉ chủ phòng mới được đổi chế độ âm thanh');
        }
        console.log(`[AUDIO MODE CHANGE] ${roomId} - Player ${userId} changed mode to ${mode}`);
        roomAudioModes.set(roomId, mode);
        // Persist lua chon cua host xuong DB (neu bang rooms co cot audio_mode) de deploy lai khong mat.
        // Neu cot chua co thi update loi -> catch bo qua, RAM van dung.
        supabase.from('rooms').update({audio_mode: mode}).eq('id', roomId).then(()=>{}).catch(()=>{});
        const game = activeGames.get(roomId);
        if(game) game.audioMode = mode;
        io.to(roomId).emit('audio-mode-changed', {roomId, mode, userId});
      });
    }catch(e){ console.log('change-audio-mode err', e.message); }
  });

  socket.on('get-room-audio-mode', ({roomId})=>{
    try{
      const mode = roomAudioModes.get(roomId) || DEFAULT_AUDIO_MODE;
      socket.emit('room-audio-mode', {roomId, mode});
    }catch(e){}
  });

  // ==== NEW: TOGGLE READY - chỉ guest, host không cần ready ====
  socket.on('toggle-ready', async ({roomId, userId, isReady})=>{
    try{
      if(!roomId || !userId) return;
      const {data: room} = await supabase.from('rooms').select('host_id').eq('id', roomId).single();
      const hostId = room ? room.host_id : roomHosts.get(roomId);
      if(hostId && hostId === userId){
        return socket.emit('error', 'Chủ phòng không cần sẵn sàng');
      }
      const game = activeGames.get(roomId);
      if(game && isReservePlayer(roomId, userId)){
        return socket.emit('error', '🪑 Bạn đang dự bị, chờ ván kết thúc rồi bấm Sẵn sàng nhé!');
      }
      if(game && game.isDrawing){
        return socket.emit('error', 'Phòng đang chơi, không thể đổi trạng thái sẵn sàng');
      }
      if(!roomReadyStates.has(roomId)){
        roomReadyStates.set(roomId, new Map());
      }
      const readyMap = roomReadyStates.get(roomId);
      readyMap.set(userId, !!isReady);
      // AUTO-KICK: san sang -> dung dem; bo san sang -> dem lai tu 0 (neu khong dang doi ve).
      if(isReady) _clearNotReadySince(roomId, userId);
      else { const cm = roomChangingStates.get(roomId); if(!(cm && cm.get(userId))) _markNotReadySince(roomId, userId); }
      console.log(`[READY] ${roomId} - ${userId} isReady=${isReady}`);

      // Lấy username
      let username = userId.slice(0,6);
      try{
        const {data: player} = await supabase.from('room_players').select('username').eq('room_id', roomId).eq('user_id', userId).maybeSingle();
        if(player && player.username) username = player.username;
        else {
          const uname = await getUsernameById(userId);
          if(uname) username = uname;
        }
      }catch(e){}

      io.to(roomId).emit('ready-update', {roomId, userId, username, isReady: !!isReady});
      // Badge rieng cho tam ve cua nguoi vua bam - frontend chi can cap nhat 1 ve, khong can ve lai ca danh sach
      io.to(roomId).emit('ticket-ready-update', { roomId, userId, username, isReady: !!isReady, isHost: false, showBadge: !!isReady, badgeText: !!isReady ? '✅ Đã sẵn sàng' : '⏳ Chưa sẵn sàng' });
      // Emit lại players-update với isReady (chu phong luon ready)
      const {data: players} = await supabase.from('room_players').select('*').eq('room_id', roomId);
      const playersWithReady = attachReady(roomId, players, hostId);
      io.to(roomId).emit('players-update', playersWithReady);
    }catch(e){ console.log('toggle-ready error', e.message); }
  });

  // ==== NEW: CHANGE BET - chi chu phong, chi khi waiting ====
  const handleChangeBetSocket = async ({roomId, userId, betAmount}) => {
    const r = await changeRoomBet(roomId, userId || socket.data.userId, betAmount);
    if(!r.ok) return socket.emit('error', r.error);
    socket.emit('bet-changed-ok', { roomId, ...r });
  };
  socket.on('change-bet', handleChangeBetSocket);
  socket.on('update-bet', handleChangeBetSocket); // alias cho frontend cu

  // ==== NEW: CHANGE TICKET - đổi vé khác không cần rời phòng ====
    // ==== CHANGE TICKET - doi ve khac khong can roi phong (ho tro MULTI-VE) ====
  // Client gui: {tickets:[{ticket,color}...]} (chon nhieu ve luc dau thi doi ve cung gui nhieu ve)
  // hoac {ticket, ticketColor} cu (1 ve) de tuong thich client cu.
  // - Validate TAT CA ve moi, ve nao sai luat -> tu choi toan bo, giu nguyen ve cu.
  // - Check trung: bat ky ve moi nao trung voi bat ky ve nao cua NGUOI KHAC trong phong
  //   (so sanh tung ve, khong so sanh nguyen mang) -> tu choi, giu ve cu.
  // - Luu multi-ve bang packTicketsForDB nhu join-room / tao phong, khong rut ve 1 ve.
  socket.on('change-ticket', async ({roomId, userId, ticket, ticketColor, tickets, isDemo})=>{
    try{
      if(!roomId || !userId) return socket.emit('error','Thiếu thông tin vé');
      const newList = extractTicketsFromClient({tickets, ticket, ticketColor});
      if(!newList || newList.length===0){
        return socket.emit('error','Vé không hợp lệ: mỗi hàng phải có đúng 5 số, mỗi số phải nằm đúng khoảng của cột đó và không trùng số. Vé cũ vẫn được giữ nguyên.');
      }
      const game = activeGames.get(roomId);
      // Du bi duoc doi ve trong luc cho van sau (ve du bi khong nam trong van dang quay)
      if(game && game.isDrawing && !isReservePlayer(roomId, userId)){
        return socket.emit('error','Phòng đang quay, không thể đổi vé');
      }
      // Check trung ve voi NGUOI KHAC: tung ve moi vs tung ve cua tung nguoi khac.
      const {data: allPlayers} = await supabase.from('room_players').select('*').eq('room_id', roomId);
      const newKeys = new Set(newList.map(x=> JSON.stringify(x.ticket)));
      let takenTicket = null;
      for(const p of (allPlayers||[])){
        if(p.user_id === userId) continue; // ve minh cu khong tinh la trung
        for(const t of normalizePlayerTickets(p)){
          if(newKeys.has(JSON.stringify(t.ticket))){ takenTicket = t.ticket; break; }
        }
        if(takenTicket) break;
      }
      if(takenTicket){
        return socket.emit('error','Vé đã được người khác chọn, hãy chọn vé khác');
      }
      // FIX: doi ve khong duoc doi che do that/demo de luon che do phong. Client gui isDemo khac mode phong se bi ep ve mode phong.
      const { data: roomRowForTicket } = await supabase.from('rooms').select('host_id').eq('id', roomId).single();
      const hostIdForTicket = roomRowForTicket?.host_id || roomHosts.get(roomId);
      const roomIsDemoTicket = getRoomIsDemo(allPlayers, hostIdForTicket);
      const finalIsDemoTicket = roomIsDemoTicket !== null ? roomIsDemoTicket : !!isDemo;
      // Update DB (multi-ve: ticket co the la mang, ticket_color co the la mang mau)
      const packed = packTicketsForDB(newList);
      const {data: updated, error} = await supabase.from('room_players').update({ticket: packed.ticket, ticket_color: packed.ticket_color, is_demo: finalIsDemoTicket}).eq('room_id', roomId).eq('user_id', userId).select().single();
      if(error){
        console.log('change-ticket DB error', error.message);
        return socket.emit('error','Không thể đổi vé: '+error.message);
      }
      // Reset ready khi đổi vé
      if(roomReadyStates.has(roomId)){
        roomReadyStates.get(roomId).set(userId, false);
      }
      let username = userId.slice(0,6);
      try{
        if(updated && updated.username) username = updated.username;
        else {
          const uname = await getUsernameById(userId);
          if(uname) username = uname;
        }
      }catch(e){}

      console.log(`[TICKET CHANGED] ${roomId} - ${username} (${userId}) changed ticket (${newList.length} ve)`);

      io.to(roomId).emit('ticket-changed', {
        roomId,
        userId,
        username,
        tickets: newList,
        ticket: packed.ticket,
        ticketColor: packed.ticket_color,
        ticketColors: newList.map(x=> x.color),
        isDemo: finalIsDemoTicket
      });

      // Gửi lại danh sách players với ready reset
      const {data: players} = await supabase.from('room_players').select('*').eq('room_id', roomId);
      const playersWithReady = attachReady(roomId, players, hostIdForTicket);
      io.to(roomId).emit('players-update', playersWithReady);
      io.to(roomId).emit('ready-update', {roomId, userId, username, isReady: false});
      io.to(roomId).emit('ticket-ready-update', { roomId, userId, username, isReady: false, isHost: false, showBadge: false, badgeText: '⏳ Chưa sẵn sàng' });
      // AUTO-KICK: doi ve xong -> het doi ve, ve chua san sang -> bat dau dem tu luc nay.
      // Du bi doi ve trong van / dang quay thi KHONG gieo moc (moc se het han oan khi van xong).
      _setChanging(roomId, userId, false);
      if(!isReservePlayer(roomId, userId) && !(game && game.isDrawing)) _markNotReadySince(roomId, userId);

    }catch(e){ console.log('change-ticket error', e.message); }
  });

  // ==== DANG DOI VE: chi broadcast, khong doi DB / ready ====
  // Frontend gui khi mo man hinh doi ve, gui lai changing:false khi huy / doi xong.
  socket.on('changing-ticket', ({roomId, userId, changing})=>{
    try{
      if(!roomId || !userId) return;
      _setChanging(roomId, userId, !!changing);
      // Het doi ve ma van chua san sang -> dem lai tu 0. Dang doi ve -> tam dung dem.
      if(!changing){
        const readyMap = roomReadyStates.get(roomId);
        const _gChanging = activeGames.get(roomId);
        if(!(readyMap && readyMap.get(userId)) && !isReservePlayer(roomId, userId) && !(_gChanging && _gChanging.isDrawing)) _markNotReadySince(roomId, userId);
      }
      io.to(roomId).emit('player-changing-ticket', {roomId, userId, changing: !!changing});
    }catch(e){ console.log('changing-ticket error', e.message); }
  });

// ==== KICK PLAYER - CHI CHU PHONG, CHI KHI PHONG DANG CHO ====
  socket.on('kick-player', async ({roomId, userId, targetUserId, targetUsername})=>{
    try{
      if(!roomId || !userId || !targetUserId){
        return socket.emit('kick-error', {roomId, message: 'Thiếu thông tin!'});
      }
      if(targetUserId === userId){
        return socket.emit('kick-error', {roomId, message: 'Không thể tự mời mình ra!'});
      }
      const {data: room} = await supabase.from('rooms').select('*').eq('id', roomId).single();
      if(!room) return socket.emit('kick-error', {roomId, message: 'Phòng không tồn tại!'});
      const hostId = room.host_id || roomHosts.get(roomId);
      if(hostId && hostId !== userId){
        return socket.emit('kick-error', {roomId, message: 'Chỉ chủ phòng mới được mời người khác ra khỏi phòng!'});
      }
      const {data: target} = await supabase.from('room_players').select('*').eq('room_id', roomId).eq('user_id', targetUserId).maybeSingle();
      const game = activeGames.get(roomId);
      // Dang quay chi khong kick duoc nguoi dang choi; nguoi DU BI thi host van kick duoc
      if(((game && game.isDrawing) || room.status === 'playing' || room.status === 'counting') && !isReservePlayer(roomId, targetUserId)){
        return socket.emit('kick-error', {roomId, message: 'Phòng đang quay số, không thể mời ra khỏi phòng!'});
      }
      if(!target) return socket.emit('kick-error', {roomId, message: 'Người này đã rời phòng rồi!'});
      if(target.is_bot) return socket.emit('kick-error', {roomId, message: 'Không thể mời bot ra khỏi phòng!'});
      const kickedName = target.username || targetUsername || 'Người chơi';
      await supabase.from('room_players').delete().eq('room_id', roomId).eq('user_id', targetUserId);
      removeReservePlayer(roomId, targetUserId);
      if(roomReadyStates.has(roomId)) roomReadyStates.get(roomId).delete(targetUserId);
      _clearNotReadySince(roomId, targetUserId);
      _clearOfflineSince(roomId, targetUserId);
      if(roomChangingStates.has(roomId)) roomChangingStates.get(roomId).delete(targetUserId);
      console.log(`[KICK] ${roomId} - host ${userId} kicked ${targetUserId} (${kickedName})`);
      // Bao cho ca phong TRUOC khi cat socket cua nguoi bi kick khoi room
      io.to(roomId).emit('player-kicked', {roomId, userId: targetUserId, username: kickedName, kickedBy: userId});
      socket.emit('kick-ok', {roomId, userId: targetUserId, username: kickedName});
      // WIN-LIMIT AM THAM: nguoi bi kick thi xoa khoi danh sach cho
      try{ onWinLimitPlayerLeft(roomId, targetUserId); }catch(e){}
      // Cat socket cua nguoi bi kick khoi room de ho khong nhan them event cua phong
      try{
        const sids = connectedUserSockets.get(targetUserId);
        if(sids){ for(const sid of [...sids]){ const skt = io.sockets.sockets.get(sid); if(skt) skt.leave(roomId); } }
      }catch(e){}
      const {data: players} = await supabase.from('room_players').select('*').eq('room_id', roomId);
      io.to(roomId).emit('players-update', attachReady(roomId, players, hostId));
      // Phong thu: neu nguoi bi kick lai la host (host doi giua chung) thi chuyen host.
      await transferHostIfNeeded(roomId, targetUserId, 'host_kicked');
    }catch(e){ console.log('kick-player error', e.message); socket.emit('kick-error', {roomId, message: 'Lỗi mời ra: ' + e.message}); }
  });



  // ==== TRANSFER HOST - CHU PHONG CHUYEN QUYEN CHO NGUOI KHAC (chu dong) ====
  socket.on('transfer-host', async ({roomId, userId, targetUserId, targetUsername})=>{
    try{
      if(!roomId || !userId || !targetUserId) return socket.emit('transfer-host-error', {roomId, message: 'Thiếu thông tin!'});
      if(targetUserId === userId) return socket.emit('transfer-host-error', {roomId, message: 'Không thể chuyển cho chính mình!'});
      const {data: room} = await supabase.from('rooms').select('*').eq('id', roomId).single();
      if(!room) return socket.emit('transfer-host-error', {roomId, message: 'Phòng không tồn tại!'});
      const hostId = room.host_id || roomHosts.get(roomId);
      if(hostId && hostId !== userId) return socket.emit('transfer-host-error', {roomId, message: 'Chỉ chủ phòng mới được chuyển quyền!'});
      const game = activeGames.get(roomId);
      if((game && game.isDrawing) || room.status === 'playing' || room.status === 'counting') return socket.emit('transfer-host-error', {roomId, message: 'Phòng đang quay, không thể chuyển chủ phòng!'});
      const {data: target} = await supabase.from('room_players').select('*').eq('room_id', roomId).eq('user_id', targetUserId).maybeSingle();
      if(!target) return socket.emit('transfer-host-error', {roomId, message: 'Người này đã rời phòng rồi!'});
      if(target.is_bot) return socket.emit('transfer-host-error', {roomId, message: 'Không thể chuyển cho bot!'});
      await supabase.from('rooms').update({host_id: targetUserId}).eq('id', roomId);
      roomHosts.set(roomId, targetUserId);
      if(roomReadyStates.has(roomId)){
        const m = roomReadyStates.get(roomId);
        m.set(targetUserId, true); // host moi mac dinh san sang
        m.set(userId, false); // host cu ve lam khach -> phai bam san sang lai
      }
      const newName = target.username || targetUsername || 'Người chơi';
      console.log(`[HOST TRANSFER MANUAL] ${roomId} - ${userId} -> ${targetUserId} (${newName})`);
      io.to(roomId).emit('host-changed', {roomId, oldHostId: userId, newHostId: targetUserId, newHostUsername: newName, reason: 'manual_transfer', message: `👑 ${newName} đã trở thành chủ phòng!`});
      io.to(roomId).emit('toast', {message: `👑 ${newName} đã trở thành chủ phòng!`, type:'info'});
      socket.emit('transfer-host-ok', {roomId, newHostId: targetUserId, newHostUsername: newName});
      await broadcastPlayersWithReady(roomId);
    }catch(e){ console.log('transfer-host error', e.message); socket.emit('transfer-host-error', {roomId, message: 'Lỗi chuyển chủ phòng: ' + e.message}); }
  });

socket.on('false-win-detected', ({roomId, winner, reason, drawnCount})=>{
    console.warn(`[FALSE WIN] ${roomId} client báo win ảo ${winner?.username||winner?.user_id} - ${reason} - drawn ${drawnCount}`);
  });
  socket.on('request-continue-game', ({roomId})=>{
    const game = activeGames.get(roomId);
    if(game && !game.isDrawing){
      console.log(`[CONTINUE] ${roomId} yêu cầu tiếp tục sau false win`);
      game.isDrawing = true;
      game.waitingForAcks = false;
      // Tiếp tục sẽ do drawNextWithSync tự chạy, ở đây chỉ reset
      if(game.clientAcks) game.clientAcks.clear();
    } else if(game && game.waitingForAcks){
      game.clientAcks.clear();
      game.waitingForAcks = false;
    }
  });

  socket.on('send-chat', async ({roomId, userId, username, text})=>{
    try{
      if(!roomId || !text) return;
      const cleanText = text.toString().trim().slice(0,200);
      if(!cleanText) return;
      const now = Date.now();
      if(socket.data.lastChat && now - socket.data.lastChat < 800){
        return socket.emit('error','Bạn chat quá nhanh!');
      }
      socket.data.lastChat = now;
      let chatUsername = username;
      if(!chatUsername && userId){
        chatUsername = await getUsernameById(userId) || 'Người chơi';
      }
      const chatData = {
        roomId,
        userId,
        username: chatUsername || 'Người chơi',
        text: cleanText,
        timestamp: new Date().toLocaleTimeString('vi-VN', {hour:'2-digit', minute:'2-digit', timeZone: 'Asia/Ho_Chi_Minh'})
      };
      socket.to(roomId).emit('chat-message', chatData);
    }catch(e){ console.log('send-chat error', e.message); }
  });

  // ===== PRIVATE MESSAGE: nhắn riêng trong phòng - ROBUST =====
  socket.on('private-message', async ({roomId, fromUserId, fromUsername, toUserId, toUsername, text})=>{
    try{
      if(!fromUserId || !toUserId || !text) return;
      const cleanText = text.toString().trim().slice(0,300);
      if(!cleanText) return;
      // FIX HOST PRIVATE CHAT - NGUYEN NHAN GOC:
      // Chu phong tao phong bang POST /api/rooms (HTTP, khong co socket) nen chi co row trong room_players,
      // chua he socket.join(roomId) / connectedUserSockets neu frontend khong goi lai join-room cho chu phong
      // (frontend tuong chu phong "da o trong phong roi"). Nguoi choi thuong bat buoc phai join-room nen duoc dang ky.
      // He qua: socket.data.roomId cua chu phong bi stale / undefined -> effectiveRoomId = 'unknown',
      // va khi nguoi kia reply thi server khong tim thay chu phong trong connectedUserSockets + khong co trong kenh room
      // nen tin bi roi. Fix: tu dong dang ky + join lai ngay khi chu phong gui tin, khong can doi frontend sua.
      let _fromUserId = fromUserId;
      let _toUserId = toUserId;
      // Neu frontend gui toUserId la room_players.id (so nguyen, id cua row) thay vi user_id (UUID) thi resolve ve user_id
      // Truong hop nay hay gap o danh sach nguoi choi cua chu phong vi chu phong lay players tu room_players.
      try{
        const _isRowId = (v)=> v != null && String(v).trim() !== '' && /^[0-9]+$/.test(String(v).trim()) && !String(v).includes('-');
        if(_isRowId(_toUserId) && !connectedUserSockets.has(_toUserId)){
          const {data: _row} = await supabase.from('room_players').select('user_id, room_id').eq('id', Number(_toUserId)).maybeSingle();
          if(_row && _row.user_id){ _toUserId = _row.user_id; if(!toUsername) toUsername = null; }
        }
        if(_isRowId(_fromUserId) && !connectedUserSockets.has(_fromUserId)){
          const {data: _row2} = await supabase.from('room_players').select('user_id').eq('id', Number(_fromUserId)).maybeSingle();
          if(_row2 && _row2.user_id) _fromUserId = _row2.user_id;
        }
      }catch(e){}
      fromUserId = _fromUserId;
      toUserId = _toUserId;
      // Tu dong dang ky socket cua nguoi GUI (dac biet la chu phong chua tung join-room) + cho socket join lai phong
      try{
        if(!connectedUserSockets.has(fromUserId)) connectedUserSockets.set(fromUserId, new Set());
        connectedUserSockets.get(fromUserId).add(socket.id);
        socket.data.userId = fromUserId;
      }catch(e){}
      let senderName = fromUsername;
      if(!senderName && fromUserId){
        senderName = await getUsernameById(fromUserId);
      }
      let receiverName = toUsername;
      if(!receiverName && toUserId){
        receiverName = await getUsernameById(toUserId);
      }
      // Resolve effectiveRoomId: uu tien roomId gui len, neu khong co / unknown thi lay tu socket cua nguoi nhan hoac DB
      let effectiveRoomId = roomId || socket.data.roomId || null;
      if(!effectiveRoomId || effectiveRoomId === 'unknown'){
        try{
          const _tSocks = connectedUserSockets.get(toUserId);
          if(_tSocks && _tSocks.size>0){
            for(const _sid of _tSocks){ const _s = io.sockets.sockets.get(_sid); if(_s && _s.data && _s.data.roomId){ effectiveRoomId = _s.data.roomId; break; } }
          }
        }catch(e){}
      }
      if(!effectiveRoomId || effectiveRoomId === 'unknown'){
        try{
          const {data: _rp} = await supabase.from('room_players').select('room_id').eq('user_id', toUserId).maybeSingle();
          if(_rp && _rp.room_id) effectiveRoomId = _rp.room_id;
          else {
            const {data: _rp2} = await supabase.from('room_players').select('room_id').eq('user_id', fromUserId).maybeSingle();
            if(_rp2 && _rp2.room_id) effectiveRoomId = _rp2.room_id;
          }
        }catch(e){}
      }
      if(!effectiveRoomId) effectiveRoomId = 'unknown';
      // Cho socket cua nguoi gui join lai phong de lan sau khong bi stale nua
      try{ if(effectiveRoomId && effectiveRoomId !== 'unknown'){ socket.join(effectiveRoomId); socket.data.roomId = effectiveRoomId; } }catch(e){}
      const msgData = {
        roomId: effectiveRoomId,
        fromUserId,
        fromUsername: senderName,
        toUserId,
        toUsername: receiverName,
        text: cleanText,
        timestamp: new Date().toLocaleTimeString('vi-VN', {hour:'2-digit', minute:'2-digit', timeZone: 'Asia/Ho_Chi_Minh'}),
        messageId: Date.now() + '_' + fromUserId
      };
      
      let delivered = 0;
      const targetSockets = connectedUserSockets.get(toUserId);
      if(targetSockets && targetSockets.size>0){
        for(const sockId of targetSockets){
          try{
            const targetSocket = io.sockets.sockets.get(sockId);
            if(targetSocket){
              targetSocket.emit('private-message-received', msgData);
              delivered++;
            }
          }catch(e){}
        }
      }
      
      if(delivered===0 && effectiveRoomId){
        try{
          const socketsInRoom = await io.in(effectiveRoomId).fetchSockets();
          for(const s of socketsInRoom){
            if(s.data && s.data.userId === toUserId){
              io.to(s.id).emit('private-message-received', msgData);
              delivered++;
            }
          }
        }catch(e){ console.log('fetchSockets private error', e.message); }
      }
      
      if(delivered===0){
        try{
          for(const [sid, sock] of io.sockets.sockets){
            if(sock.data && sock.data.userId === toUserId){
              sock.emit('private-message-received', msgData);
              delivered++;
            }
          }
        }catch(e){}
      }
      
      socket.emit('private-message-sent', msgData);
      console.log(`[PRIVATE] ${effectiveRoomId} ${fromUserId} (${senderName}) -> ${toUserId} (${receiverName}): ${cleanText.slice(0,30)} - delivered to ${delivered} sockets`);
      
      if(delivered===0){
        socket.emit('error', 'Không tìm thấy người nhận (họ có thể đã rời phòng)');
      }
    }catch(e){ console.log('private-message error', e.message); }
  });

  // ===== PRIVATE MESSAGE READ RECEIPT: đã xem =====
  socket.on('private-message-read', async ({roomId, readerId, readerUsername, senderId, messageIds})=>{
    try{
      if(!readerId || !senderId) return;
      // FIX giong private-message: tu dong dang ky socket cua nguoi doc (chu phong) neu chua co
      try{
        if(!connectedUserSockets.has(readerId)) connectedUserSockets.set(readerId, new Set());
        connectedUserSockets.get(readerId).add(socket.id);
        socket.data.userId = readerId;
        if(roomId){ socket.join(roomId); socket.data.roomId = roomId; }
      }catch(e){}
      const effectiveRoomId = roomId || socket.data.roomId || 'unknown';
      let readerName = readerUsername;
      if(!readerName && readerId){
        readerName = await getUsernameById(readerId);
      }
      
      const readData = {
        roomId: effectiveRoomId,
        readerId,
        readerUsername: readerName,
        senderId,
        messageIds: messageIds || [],
        timestamp: Date.now(),
        readAt: new Date().toLocaleTimeString('vi-VN', {hour:'2-digit', minute:'2-digit', timeZone: 'Asia/Ho_Chi_Minh'})
      };
      
      // Gửi cho người gửi để hiện "Đã xem"
      let delivered = 0;
      const senderSockets = connectedUserSockets.get(senderId);
      if(senderSockets && senderSockets.size>0){
        for(const sockId of senderSockets){
          try{
            const targetSocket = io.sockets.sockets.get(sockId);
            if(targetSocket){
              targetSocket.emit('private-message-read-receipt', readData);
              delivered++;
            }
          }catch(e){}
        }
      }
      
      if(delivered===0 && effectiveRoomId){
        try{
          const socketsInRoom = await io.in(effectiveRoomId).fetchSockets();
          for(const s of socketsInRoom){
            if(s.data && s.data.userId === senderId){
              io.to(s.id).emit('private-message-read-receipt', readData);
              delivered++;
            }
          }
        }catch(e){}
      }
      
      if(delivered===0){
        try{
          for(const [sid, sock] of io.sockets.sockets){
            if(sock.data && sock.data.userId === senderId){
              sock.emit('private-message-read-receipt', readData);
              delivered++;
            }
          }
        }catch(e){}
      }
      
      console.log(`[READ RECEIPT] ${effectiveRoomId} ${readerId} đã xem tin nhắn của ${senderId} - delivered:${delivered}`);
    }catch(e){ console.log('private-message-read error', e.message); }
  });

  // ===== FRIEND REQUEST: kết bạn trong phòng - ROBUST =====
  socket.on('send-friend-request', async ({roomId, fromUserId, fromUsername, toUserId, toUsername})=>{
    try{
      if(!fromUserId || !toUserId) return;
      // FIX giong private-message: chu phong chua join-room thi van dang ky duoc
      try{
        if(!connectedUserSockets.has(fromUserId)) connectedUserSockets.set(fromUserId, new Set());
        connectedUserSockets.get(fromUserId).add(socket.id);
        socket.data.userId = fromUserId;
        if(roomId){ socket.join(roomId); socket.data.roomId = roomId; }
      }catch(e){}
      if(fromUserId === toUserId) return socket.emit('error','Không thể kết bạn với chính mình');
      
      const key = toUserId + '_' + fromUserId;
      if(pendingFriendRequests.has(key)){
        return socket.emit('error','Đã gửi lời mời rồi, đang chờ phản hồi');
      }
      
      let senderName = fromUsername;
      if(!senderName && fromUserId){
        senderName = await getUsernameById(fromUserId);
      }
      let receiverName = toUsername;
      if(!receiverName && toUserId){
        receiverName = await getUsernameById(toUserId);
      }
      
      const effectiveRoomId = roomId || socket.data.roomId || 'unknown';
      
      const requestData = {
        roomId: effectiveRoomId,
        fromUserId,
        fromUsername: senderName,
        toUserId,
        toUsername: receiverName,
        timestamp: Date.now(),
        requestId: key
      };
      
      pendingFriendRequests.set(key, requestData);
      
      let delivered = 0;
      const targetSockets = connectedUserSockets.get(toUserId);
      if(targetSockets && targetSockets.size>0){
        for(const sockId of targetSockets){
          try{
            const targetSocket = io.sockets.sockets.get(sockId);
            if(targetSocket){
              targetSocket.emit('friend-request-received', requestData);
              delivered++;
            }
          }catch(e){}
        }
      }
      
      if(delivered===0 && effectiveRoomId){
        try{
          const socketsInRoom = await io.in(effectiveRoomId).fetchSockets();
          for(const s of socketsInRoom){
            if(s.data && s.data.userId === toUserId){
              io.to(s.id).emit('friend-request-received', requestData);
              delivered++;
            }
          }
        }catch(e){}
      }
      
      if(delivered===0){
        try{
          for(const [sid, sock] of io.sockets.sockets){
            if(sock.data && sock.data.userId === toUserId){
              sock.emit('friend-request-received', requestData);
              delivered++;
            }
          }
        }catch(e){}
      }
      
      socket.emit('friend-request-sent', requestData);
      console.log(`[FRIEND-REQ] ${effectiveRoomId} ${fromUserId} -> ${toUserId} delivered:${delivered}`);
      
      if(delivered===0){
        socket.emit('error', 'Không tìm thấy người nhận (họ có thể đã rời phòng)');
      }
      
      setTimeout(()=>{
        pendingFriendRequests.delete(key);
      }, 300000);
      
    }catch(e){ console.log('friend-request error', e.message); }
  });

  socket.on('friend-request-response', async ({roomId, requestId, fromUserId, toUserId, action})=>{
    try{
      if(!requestId || !action) return;
      const reqData = pendingFriendRequests.get(requestId);
      if(!reqData) return;
      
      const responseData = {
        roomId: roomId || reqData.roomId,
        requestId,
        fromUserId: reqData.fromUserId,
        fromUsername: reqData.fromUsername,
        toUserId: reqData.toUserId,
        toUsername: reqData.toUsername,
        action,
        timestamp: Date.now()
      };
      
      if(action === 'accept'){
        try{
          await supabase.from('friends').insert({
            user_id: reqData.fromUserId,
            friend_id: reqData.toUserId,
            status: 'accepted'
          });
          await supabase.from('friends').insert({
            user_id: reqData.toUserId,
            friend_id: reqData.fromUserId,
            status: 'accepted'
          });
        }catch(e){ console.log('friend save error', e.message); }
        pendingFriendRequests.delete(requestId);
      }else if(action === 'decline'){
        pendingFriendRequests.delete(requestId);
      }
      
      const fromSockets = connectedUserSockets.get(reqData.fromUserId);
      const toSockets = connectedUserSockets.get(reqData.toUserId);
      
      if(fromSockets){
        for(const sockId of fromSockets){
          try{
            const s = io.sockets.sockets.get(sockId);
            if(s) s.emit('friend-request-responded', responseData);
          }catch(e){}
        }
      }
      if(toSockets){
        for(const sockId of toSockets){
          try{
            const s = io.sockets.sockets.get(sockId);
            if(s) s.emit('friend-request-responded', responseData);
          }catch(e){}
        }
      }
      
      // Fallback broadcast to room
      try{
        if(reqData.roomId){
          io.to(reqData.roomId).emit('friend-request-responded', responseData);
        }
      }catch(e){}
      
      console.log(`[FRIEND-RESP] ${requestId} -> ${action}`);
    }catch(e){ console.log('friend-response error', e.message); }
  });

  // REGISTER-SOCKET: cho phep chu phong (tao phong bang HTTP) dang ky socket ma khong can join-room lai.
  // Frontend co the goi 1 lan khi vao phong: socket.emit('register-socket', {userId, roomId})
  // Neu khong goi, private-message van tu dong dang ky o tren.
  socket.on('register-socket', async ({userId, roomId})=>{
    try{
      if(!userId) return;
      if(!connectedUserSockets.has(userId)) connectedUserSockets.set(userId, new Set());
      connectedUserSockets.get(userId).add(socket.id);
      socket.data.userId = userId;
      if(roomId){ socket.join(roomId); socket.data.roomId = roomId; }
      // Da online lai qua register-socket -> huy timer reconnect/debounce cu,
      // neu khong timer cu van chay va kick nguoi dang online sau khi het grace.
      try{
        const _rkReg = getReconnectKey(roomId || socket.data.roomId, userId);
        const _recReg = reconnectingPlayers.get(_rkReg);
        if(_recReg){ if(_recReg.timer) clearTimeout(_recReg.timer); reconnectingPlayers.delete(_rkReg); }
        const _ptReg = pendingDisconnectTimers.get(_rkReg);
        if(_ptReg){ clearTimeout(_ptReg); pendingDisconnectTimers.delete(_rkReg); }
      }catch(e){}
      socket.emit('register-socket-ok', {userId, roomId: roomId || socket.data.roomId});
    }catch(e){ console.log('register-socket error', e.message); }
  });

  socket.on('leave-room', async ({roomId, userId, username, keepSeat, intentional, reason})=>{
    try{
      if(roomId) socket.leave(roomId);
      // FIX: keepSeat=true (app background / vang / doi van sau) -> chi roi socket, GIU nguyen row room_players + ve
      if(keepSeat){
        console.log(`[LEAVE KEEP-SEAT] ${roomId} - ${userId || socket.data.userId} roi tam, giu ve`);
        return;
      }
      // PHAN BIET ROI TU Y vs ROT MANG:
      // - Nut "Roi phong" (leaveRoom() o client) gui intentional:true / reason:'manual_leave' -> xu thua + tru tien + co the kich hoat last-man.
      // - Rot mang / tu dong roi (intentional:false, reason:'disconnect'/'network'/'auto') -> GIU GHE, KHONG tru tien, KHONG last-man.
      //   Duong nay khong nen emit leave-room, nhung neu co emit nham thi server chan o day thay vi xu thua oan.
      // - Client cu khong gui intentional (undefined) -> giu hanh vi cu: coi la roi tu y (vi leave-room truoc day chi duoc goi tu nut Roi phong).
      const _leaveReason = (reason || '').toString().toLowerCase();
      const isIntentionalLeave = (intentional === undefined || intentional === null)
        ? !(['disconnect','network','reconnect','auto','unload'].includes(_leaveReason))
        : !!intentional;
      if(!isIntentionalLeave){
        console.log(`[LEAVE IGNORED-NON-INTENTIONAL] ${roomId} - ${userId || socket.data.userId} reason=${reason||'disconnect'} -> giu ghe, khong xu thua`);
        return;
      }
      let leavingUserId = userId || socket.data.userId;
      // Cleanup tracking
      if(leavingUserId && connectedUserSockets.has(leavingUserId)){
        const set = connectedUserSockets.get(leavingUserId);
        set.delete(socket.id);
        if(set.size===0) connectedUserSockets.delete(leavingUserId);
      }
      let leavingRoomId = roomId || socket.data.roomId;
      let leavingUsername = username;
      if(!leavingUsername && leavingUserId){
        leavingUsername = await getUsernameById(leavingUserId);
      }
      if(leavingRoomId && leavingUserId){
        const game = activeGames.get(leavingRoomId);
        // Lay room row truoc de biet status counting/waiting ngay ca khi chua co game trong activeGames
        let _roomRowLeave = null;
        try{ const _rr = await supabase.from('rooms').select('*').eq('id', leavingRoomId).single(); _roomRowLeave = _rr ? _rr.data : null; }catch(e){}
        const roomStatusLeave = (_roomRowLeave && _roomRowLeave.status) || (game && game.roomData && game.roomData.status) || null;
        const isPlaying = (game && game.roomData && (game.roomData.status === 'playing' || game.roomData.status === 'counting')) || roomStatusLeave === 'playing' || roomStatusLeave === 'counting';
        const isCountingNoGame = !game && roomStatusLeave === 'counting';
        const isReserveLeave = isReservePlayer(leavingRoomId, leavingUserId); // du bi roi phong: khong forfeit, khong last-man
        const betAmount = game ? (game.roomData ? game.roomData.bet_amount : null) : (_roomRowLeave ? (_roomRowLeave.bet_amount ?? _roomRowLeave.bet) : null);
        const feePercentLeave = (_roomRowLeave && _roomRowLeave.fee_percent != null) ? _roomRowLeave.fee_percent : (game && game.roomData ? game.roomData.fee_percent : 6);
        // FIX QUAN TRONG (root cause last-man khong chay): _leaveTotal / _leaveTicketCount phai khai bao NGOAI block forfeit.
        // Ban cu khai const ben trong if(!alreadyForfeited) roi dung lai o emit player-left ben ngoai -> ReferenceError,
        // catch o ngoai nuot loi, toan bo phan sau (transferHost / sync / settleLastManStanding) khong bao gio chay khi dang quay.
        let _leaveTotal = 0;
        let _leaveTicketCount = 1;
        let _leaveIsDemo = false;

        if(isPlaying && betAmount && !isReserveLeave){
          if(game){
            if(!game.forfeitedPlayers) game.forfeitedPlayers = [];
            if(!game.forfeitedAmount) game.forfeitedAmount = 0;
          }
          const alreadyForfeited = game ? game.forfeitedPlayers.some(p => p.user_id === leavingUserId) : false;
          if(!alreadyForfeited){
            // Lay so ve cua nguoi roi: uu tien originalPlayers (dang quay), fallback row room_players (dang counting, chua co game)
            let _leaveRow = game && game.originalPlayers ? game.originalPlayers.find(pl=>pl.user_id===leavingUserId) : null;
            if(!_leaveRow){
              try{ const _lr = await supabase.from('room_players').select('*').eq('room_id', leavingRoomId).eq('user_id', leavingUserId).maybeSingle(); if(_lr && _lr.data) _leaveRow = _lr.data; }catch(e){}
            }
            _leaveTicketCount = _leaveRow ? getTicketCountForPlayer(_leaveRow) : 1;
            _leaveTotal = (betAmount||0) * _leaveTicketCount;
            console.log(`Player ${leavingUserId} left during game ${leavingRoomId}, deducting ${_leaveTotal} (${_leaveTicketCount} ve x ${betAmount})`);
            try{
              const prof = await getProfileById(leavingUserId);
              if(prof){
                const playerInGame = _leaveRow || (game && game.originalPlayers ? game.originalPlayers.find(pl => pl.user_id === leavingUserId) : null);
                const isDemo = playerInGame ? playerInGame.is_demo : false;
                _leaveIsDemo = isDemo;
                if(isDemo){
                  const newDemo = Math.max(0, (prof.demo_balance || 0) - _leaveTotal);
                  await supabase.from('profiles').update({ demo_balance: newDemo }).eq('id', leavingUserId);
                  await supabase.from('transactions').insert([{user_id: leavingUserId, type:'forfeit_demo', amount: -_leaveTotal, room_id: leavingRoomId, description: `Rời phòng khi đang quay - mất ${_leaveTotal} demo (${_leaveTicketCount} vé)`}]);
                } else {
                  if((prof.balance || 0) >= _leaveTotal){
                    await supabase.from('profiles').update({ balance: prof.balance - _leaveTotal, total_wagered: (prof.total_wagered || 0) + _leaveTotal }).eq('id', leavingUserId);
                    await supabase.from('transactions').insert([{user_id: leavingUserId, type:'forfeit', amount: -_leaveTotal, room_id: leavingRoomId, description: `Rời phòng khi đang quay - mất cược ${_leaveTotal} (${_leaveTicketCount} vé)`}]);
                  }
                }
                if(game){
                  game.forfeitedPlayers.push({user_id: leavingUserId, username: leavingUsername, bet: betAmount, betTotal: _leaveTotal, ticketCount: _leaveTicketCount, is_demo: isDemo});
                  game.forfeitedAmount += _leaveTotal;
                }
                io.to(leavingRoomId).emit('player-forfeited', {
                  userId: leavingUserId,
                  username: leavingUsername || 'Người chơi',
                  forfeitedAmount: _leaveTotal, betPerTicket: betAmount, ticketCount: _leaveTicketCount,
                  totalForfeited: game ? game.forfeitedAmount : _leaveTotal,
                  isDemo: isDemo,
                  message: `${leavingUsername || 'Người chơi'} đã rời phòng khi đang quay, mất ${betAmount.toLocaleString()} xu ${isDemo ? '(demo)' : ''} vào pot!`
                });
                io.to(leavingRoomId).emit('toast', {message: `${leavingUsername || 'Người chơi'} rời phòng khi đang quay, ${betAmount.toLocaleString()} xu ${isDemo ? 'demo' : ''} của họ sẽ cộng cho người thắng!`, type:'warning'});
              }
            }catch(e){ console.log('forfeit deduct error', e.message); }
          }
        }

        await supabase.from('room_players').delete().eq('room_id', leavingRoomId).eq('user_id', leavingUserId);
        removeReservePlayer(leavingRoomId, leavingUserId);
        // Xoa trang thai san sang cua nguoi roi de chu phong khong thay badge cu
        if(roomReadyStates.has(leavingRoomId)) roomReadyStates.get(leavingRoomId).delete(leavingUserId);
        // WIN-LIMIT AM THAM: nguoi roi thi khong can doi ho win nua, tranh ket chan
        try{ onWinLimitPlayerLeft(leavingRoomId, leavingUserId); }catch(e){}
        io.to(leavingRoomId).emit('player-left', {userId: leavingUserId, username: leavingUsername || 'Người chơi', roomId: leavingRoomId, wasPlaying: !!isPlaying && !isReserveLeave, isReserve: isReserveLeave, forfeited: (isPlaying && !isReserveLeave) ? _leaveTotal : 0, betPerTicket: betAmount, ticketCount: _leaveTicketCount, reason: 'manual_leave', intentional: true});
        io.to(leavingRoomId).emit('ticket-ready-update', { roomId: leavingRoomId, userId: leavingUserId, username: leavingUsername || 'Người chơi', isReady: false, showBadge: false });
        const {data: remainingPlayers} = await supabase.from('room_players').select('*').eq('room_id', leavingRoomId);
        const { data: roomRowForLeave } = await supabase.from('rooms').select('host_id').eq('id', leavingRoomId).single();
        io.to(leavingRoomId).emit('players-update', attachReady(leavingRoomId, remainingPlayers, roomRowForLeave?.host_id || roomHosts.get(leavingRoomId)));
        // ===== HOST TRANSFER: host roi that -> chuyen cho nguoi that vao som nhat con lai =====
        // (keepSeat tam roi da return som o tren nen khong chay vao day)
        await transferHostIfNeeded(leavingRoomId, leavingUserId, 'host_left');

        // ===== FIX SYNC: khi rời phòng trong lúc đang quay, loại khỏi danh sách chờ audio =====
        if(game){
          try{
            // cập nhật RAM players để vòng quay sau dùng danh sách mới
            game.players = excludeReserveFromGamePlayers(leavingRoomId, remainingPlayers || []); // du bi khong vao game.players
            // loại user rời khỏi ack set nếu đã ack trước đó (tránh treo đếm ack ảo)
            if(game.clientAcks){
              if(game.clientAcks.has(leavingUserId)) game.clientAcks.delete(leavingUserId);
              // cũng xóa theo socket.id nếu trùng (phòng thủ)
              if(game.clientAcks.has(leavingUserId.toString())) game.clientAcks.delete(leavingUserId.toString());
            }
            const stillReal = filterPlayingRealPlayers(leavingRoomId, remainingPlayers).length; // chi dem nguoi dang choi, khong dem du bi
            if(stillReal === 0){
              console.log(`[LEAVE SYNC] ${leavingRoomId} - No real players left after ${leavingUserId} left, clearing sync`);
              game.expectedAcks = 0;
              if(game.clientAcks) game.clientAcks.clear();
              game.waitingForAcks = false;
              io.to(leavingRoomId).emit('sync-complete', {roomId: leavingRoomId, reason:'no_real_players', got:0, expected:0});
              io.to(leavingRoomId).emit('sync-waiting', {roomId: leavingRoomId, got:0, expected:0, need:0});
            } else {
              const newExpected = Math.max(1, stillReal);
              if(newExpected !== game.expectedAcks){
                console.log(`[LEAVE SYNC] ${leavingRoomId} - Player ${leavingUserId} (${leavingUsername}) left, expectedAcks ${game.expectedAcks} -> ${newExpected} (remaining real: ${stillReal})`);
                game.expectedAcks = newExpected;
              }
              if(game.waitingForAcks){
                io.to(leavingRoomId).emit('sync-waiting', {
                  roomId: leavingRoomId,
                  drawIndex: game.currentDrawIndex,
                  number: game.drawn && game.drawn.length>0 ? game.drawn[game.drawn.length-1] : null,
                  got: game.clientAcks ? game.clientAcks.size : 0,
                  expected: game.expectedAcks,
                  need: Math.max(0, game.expectedAcks - (game.clientAcks ? game.clientAcks.size : 0))
                });
                if(game.clientAcks && game.clientAcks.size >= game.expectedAcks){
                  console.log(`[LEAVE SYNC] ${leavingRoomId} - After leave, enough acks ${game.clientAcks.size}/${game.expectedAcks}, will force next draw`);
                  io.to(leavingRoomId).emit('sync-complete', {
                    roomId: leavingRoomId,
                    got: game.clientAcks.size,
                    expected: game.expectedAcks,
                    reason: 'player_left_enough'
                  });
                }
              }
            }
          }catch(e){ console.log('[LEAVE SYNC] error', e.message); }
        }

        // ===== FIX: NẾU PHÒNG TRỐNG -> XÓA LUÔN KHỎI DB =====
        if(!remainingPlayers || remainingPlayers.length === 0){
          const realRemaining = remainingPlayers ? remainingPlayers.filter(p=>!p.is_bot).length : 0;
          if(realRemaining === 0){
            await supabase.from('rooms').delete().eq('id', leavingRoomId);
            activeGames.delete(leavingRoomId);
            roomWinLimit.delete(leavingRoomId);
            roomReservePlayers.delete(leavingRoomId);
            console.log(`[LEAVE CLEANUP] Phòng ${leavingRoomId} trống -> đã xóa`);
          }
        }

        if(game && game.players){
          const stillInRoom = filterPlayingRealPlayers(leavingRoomId, remainingPlayers); // du bi khong tinh la nguoi con lai trong van
          console.log(`[LEAVE DECISION] ${leavingRoomId} - stillInRoom=${stillInRoom.length} gameStatus=${game.roomData?.status} isDrawing=${game.isDrawing} isPlaying=${!!isPlaying} remainingRows=${(remainingPlayers||[]).length}`);
          if(stillInRoom.length === 0 && game.roomData && game.roomData.status !== 'finished'){
            console.log(`[BOT ONLY] Room ${leavingRoomId || roomId} - No real players left, ending game to avoid sync hang 0/1`);
            if(game.interval) clearInterval(game.interval);
            if(game.timeout) clearTimeout(game.timeout);
            if(game.clientAcks) game.clientAcks.clear();
            game.waitingForAcks = false;
            activeGames.delete(leavingRoomId || roomId);
            const _reserveRemain = (remainingPlayers||[]).filter(p=>!p.is_bot && isReservePlayer(leavingRoomId, p.user_id));
            if(_reserveRemain.length>0){
              // Con nguoi du bi: khong dong phong, thang du bi len nguoi thuong + ve waiting cho van sau
              promoteReservePlayers(leavingRoomId, 'all_playing_left');
              roomReadyStates.delete(leavingRoomId);
              try{ await supabase.from('rooms').update({status:'waiting', winner_id:null}).eq('id', leavingRoomId); }catch(e){}
              io.to(leavingRoomId).emit('game-ended', {reason:'all_playing_left_reserve_remain', message:'Người chơi ván này đã rời phòng, người dự bị có thể sẵn sàng cho ván sau'});
              io.to(leavingRoomId).emit('sync-complete', {roomId: leavingRoomId, reason:'no_playing_players', got:0, expected:0});
              io.to(leavingRoomId).emit('room-status', {status:'waiting'});
              broadcastPlayersWithReady(leavingRoomId);
            } else {
              try{
                await supabase.from('rooms').update({status:'finished'}).eq('id', leavingRoomId || roomId);
              }catch(e){}
              io.to(leavingRoomId || roomId).emit('game-ended', {reason:'all_left', message:'Tất cả người chơi đã rời phòng'});
              io.to(leavingRoomId || roomId).emit('sync-complete', {roomId: leavingRoomId || roomId, reason:'no_real_players', got:0, expected:0});
              io.to(leavingRoomId || roomId).emit('room-closed', {roomId: leavingRoomId || roomId, reason:'no_players'});
            }
          } else if(stillInRoom.length === 1 && game.roomData && game.roomData.status !== 'finished'){
            // LAST MAN: chi khi tu y roi phong (leaveRoom() intentional) moi xu thang luon. Mat ket noi khong tinh.
            await settleLastManStanding(leavingRoomId, game, remainingPlayers);
          } else if(isPlaying && stillInRoom.length > 1){
            const originalCount = game.originalPlayers ? getTotalTicketsForPlayers(game.originalPlayers.filter(x=>!x.is_bot)) : (remainingPlayers.length + (game.forfeitedPlayers ? game.forfeitedPlayers.length : 0) + 1);
            const totalPot = originalCount * betAmount;
            io.to(leavingRoomId).emit('pot-updated', {totalPot, forfeitedAmount: game.forfeitedAmount || 0, remainingCount: stillInRoom.length});
          }
        } else if(isCountingNoGame){
          // DANG DEM NGUOC, chua co game trong activeGames, gio chi con 1 nguoi that -> nguoi do thang last-man (lay tien forfeit cua nguoi vua roi)
          const stillInRoomCounting = filterPlayingRealPlayers(leavingRoomId, remainingPlayers); // du bi vao luc dem nguoc khong tinh
          console.log(`[LEAVE DECISION COUNTING] ${leavingRoomId} - stillInRoom=${stillInRoomCounting.length} forfeited=${_leaveTotal} bet=${betAmount}`);
          if(stillInRoomCounting.length === 1 && _leaveTotal > 0){
            await settleCountingLastManStanding(leavingRoomId, stillInRoomCounting[0], _leaveTotal, betAmount, feePercentLeave);
          } else if(stillInRoomCounting.length === 1 && _leaveTotal <= 0){
            // Counting nhung bet=0 (phong 0 xu) -> khong co tien de tra, chi huy dem nguoc va ve waiting
            promoteReservePlayers(leavingRoomId, 'counting_cancelled');
            await supabase.from('rooms').update({status:'waiting'}).eq('id', leavingRoomId);
            broadcastPlayersWithReady(leavingRoomId);
            io.to(leavingRoomId).emit('game-cancelled', {reason:'only_one_left', current: 1});
            io.to(leavingRoomId).emit('toast', {message: 'Chỉ còn 1 người trong phòng, đã hủy bắt đầu. Mời thêm bạn vào!', type:'warning'});
          }
        } else if(!game){
          promoteReservePlayers(leavingRoomId, 'waiting_leave', false); // du bi sot lai tu van truoc -> nguoi thuong
          // DANG CHO (waiting): chua quay, chua co pot -> KHONG cong bo thang / KHONG tra tien.
          // Chi thong bao la can them nguoi moi bat dau duoc, giu phong o waiting.
          const stillInRoomWaiting = (remainingPlayers||[]).filter(p=>!p.is_bot);
          if(stillInRoomWaiting.length === 1){
            io.to(leavingRoomId).emit('room-waiting-single', {roomId: leavingRoomId, userId: stillInRoomWaiting[0].user_id, username: stillInRoomWaiting[0].username, remaining: 1});
            io.to(leavingRoomId).emit('toast', {message: `Chỉ còn 1 người trong phòng (${stillInRoomWaiting[0].username || 'Bạn'}). Cần ít nhất 2 người mới bắt đầu được!`, type:'warning'});
          }
        }
      }
    }catch(e){ console.log('leave-room error', e.message); }
  });

  socket.on('disconnect', async ()=>{
    try{
      const userId = socket.data.userId;
      const roomId = socket.data.roomId;
      // Cleanup private chat tracking
      if(userId && connectedUserSockets.has(userId)){
        const set = connectedUserSockets.get(userId);
        set.delete(socket.id);
        if(set.size===0) connectedUserSockets.delete(userId);
      }
      if(!userId || !roomId) return;
      // FIX 3: Neu user van con socket khac trong cung phong (2 tab, reload tao socket moi truoc khi socket cu timeout)
      // thi KHONG coi la mat ket noi - bo qua disconnect cua socket cu nay.
      try{
        if(userId && connectedUserSockets.has(userId) && connectedUserSockets.get(userId).size > 0){
          console.log(`[DISCONNECT-IGNORED] ${roomId} - ${userId} still has ${connectedUserSockets.get(userId).size} other socket(s), skip`);
          return;
        }
      }catch(e){}
      const key = getReconnectKey(roomId, userId);
      if(reconnectingPlayers.has(key)){
        console.log(`[DISCONNECT] ${roomId} - ${userId} already in reconnecting map, skip duplicate`);
        return;
      }
      if(pendingDisconnectTimers.has(key)) return; // dang cho debounce
      // FIX 3: Debounce 4s - doi WiFi/4G, lock mo man hinh, background thoang qua thuong reconnect trong 2-3s.
      // Neu rejoin / recover trong 4s thi huy timer, khong emit player-disconnected, khong lam mo ve, khong spam toast.
      // Chi sau 4s van chua reconnect moi thuc su danh dau mat ket noi + bat dau grace.
      pendingDisconnectTimers.set(key, setTimeout(async ()=>{
        try{
          pendingDisconnectTimers.delete(key);
          // Kiem tra lai: da rejoin trong luc debounce chua?
          if(reconnectingPlayers.has(key)) return;
          // Neu da co socket moi (rejoin khong qua join-room ma qua recovery) thi bo qua
          if(userId && connectedUserSockets.has(userId) && connectedUserSockets.get(userId).size > 0){
            console.log(`[DISCONNECT-DEBOUNCED-IGNORED] ${roomId} - ${userId} reconnected during debounce`);
            return;
          }
          const username = await getUsernameById(userId) || 'Người chơi';
          const game = activeGames.get(roomId);
          const isPlaying = game && game.roomData && (game.roomData.status === 'playing' || game.roomData.status === 'counting');
          console.log(`[DISCONNECT] ${roomId} - ${userId} (${username}) disconnected (after 4s debounce), starting grace ${MAX_RECONNECT_ATTEMPTS}x${RECONNECT_GRACE_MS}ms, isPlaying=${!!isPlaying}`);
          // --- phan duoi la logic cu, chi chay sau debounce ---
          await handleDisconnectAfterDebounce(roomId, userId, username, game, isPlaying, key);
        }catch(e){ console.log('debounced disconnect error', e.message); }
      }, 4000));
      return;
    }catch(e){ console.log('disconnect error', e.message); }
  });
  // Helper tach ra tu logic disconnect cu - chi goi sau debounce 4s
  async function handleDisconnectAfterDebounce(roomId, userId, username, game, isPlaying, key){
    try{
      const _username = username || await getUsernameById(userId) || 'Người chơi';
      const _game = game || activeGames.get(roomId);
      const _isPlaying = (typeof isPlaying !== 'undefined') ? isPlaying : (_game && _game.roomData && (_game.roomData.status === 'playing' || _game.roomData.status === 'counting'));
      const _key = key || getReconnectKey(roomId, userId);
      
      console.log(`[DISCONNECT] ${roomId} - ${userId} (${_username}) disconnected, starting grace ${MAX_RECONNECT_ATTEMPTS}x${RECONNECT_GRACE_MS}ms, isPlaying=${!!isPlaying}`);
      
      reconnectingPlayers.set(_key, {
        attempt: 1,
        timer: null,
        username: _username,
        roomId,
        userId,
        disconnectedAt: Date.now()
      });
      
      io.to(roomId).emit('player-disconnected', {
        userId,
        username: _username,
        roomId,
        attempt: 1,
        maxAttempts: MAX_RECONNECT_ATTEMPTS,
        graceMs: RECONNECT_GRACE_MS,
        isPlaying: !!_isPlaying,
        message: `📡 ${_username} mất kết nối, đang thử lại 1/${MAX_RECONNECT_ATTEMPTS}...`
      });
      io.to(roomId).emit('player-reconnecting', {
        userId,
        username: _username,
        roomId,
        attempt: 1,
        maxAttempts: MAX_RECONNECT_ATTEMPTS,
        message: `📡 ${_username} mất kết nối, đang thử lại 1/${MAX_RECONNECT_ATTEMPTS}...`
      });
      io.to(roomId).emit('toast', {message: `📡 ${_username} mất kết nối, đang thử lại 1/${MAX_RECONNECT_ATTEMPTS} (${RECONNECT_GRACE_MS/1000}s)...`, type:'warning'});
      
      // DU BI mat mang: khong pause game, khong doi expectedAcks (ho khong nam trong van dang quay)
      if(_game && !isReservePlayer(roomId, userId)){
        try{
          const {data: remainingPlayers} = await supabase.from('room_players').select('*').eq('room_id', roomId);
          const realCount = Math.max(1, filterPlayingRealPlayers(roomId, remainingPlayers).length); // chi dem nguoi dang choi, khong dem du bi
          const isSoloRoom = roomId.startsWith('SOLO-') || realCount <= 1;
          
          if(isSoloRoom){
            console.log(`[DISCONNECT SOLO PAUSE] ${roomId} - Solo player ${userId} disconnected, pausing game`);
            _game.isPausedForReconnect = true;
            _game.waitingForReconnect = true;
            if(_game.timeout){ clearTimeout(_game.timeout); _game.timeout = null; }
            if(_game.interval){ clearInterval(_game.interval); _game.interval = null; }
            if(_game.syncCheckInterval){ clearInterval(_game.syncCheckInterval); _game.syncCheckInterval = null; }
            _game.waitingForAcks = false;
            
            io.to(roomId).emit('game-paused-reconnect', {
              roomId,
              userId,
              username: _username || 'Người chơi',
              isSolo: true,
              drawnCount: _game.drawn ? _game.drawn.length : 0,
              message: `⏸️ Game tạm dừng vì bạn mất kết nối. Đang chờ kết nối lại ${MAX_RECONNECT_ATTEMPTS}x${RECONNECT_GRACE_MS/1000}s...`,
              reason: 'solo_disconnect_pause'
            });
            io.to(roomId).emit('sync-waiting', {
              roomId,
              drawIndex: _game.currentDrawIndex,
              number: _game.drawn && _game.drawn.length>0 ? _game.drawn[_game.drawn.length-1] : null,
              got: 0,
              expected: 1,
              need: 0,
              reconnecting: true,
              isPaused: true,
              isSolo: true,
              disconnectedUserId: userId,
              message: 'Tạm dừng chờ reconnect'
            });
            io.to(roomId).emit('toast', {message: `⏸️ Solo tạm dừng vì mất mạng, chờ reconnect ${MAX_RECONNECT_ATTEMPTS} lần...`, type:'warning'});
          } else {
            if(realCount > 1){
              const newExpected = Math.max(1, realCount - 1);
              if(!_game._originalExpectedAcks) _game._originalExpectedAcks = _game.expectedAcks;
              console.log(`[DISCONNECT SYNC] ${roomId} - ${userId} disconnected, expectedAcks ${_game.expectedAcks} -> ${newExpected} (excluding disconnected)`);
              _game.expectedAcks = newExpected;
            }
            if(_game.clientAcks && _game.clientAcks.has(userId)){
              _game.clientAcks.delete(userId);
            }
            io.to(roomId).emit('sync-waiting', {
              roomId,
              drawIndex: _game.currentDrawIndex,
              number: _game.drawn && _game.drawn.length>0 ? _game.drawn[_game.drawn.length-1] : null,
              got: _game.clientAcks ? _game.clientAcks.size : 0,
              expected: _game.expectedAcks,
              need: Math.max(0, _game.expectedAcks - (_game.clientAcks ? _game.clientAcks.size : 0)),
              reconnecting: true,
              disconnectedUserId: userId
            });
            if(_game.waitingForAcks && _game.clientAcks && _game.clientAcks.size >= _game.expectedAcks){
              io.to(roomId).emit('sync-complete', {roomId, got: _game.clientAcks.size, expected: _game.expectedAcks, reason:'player_disconnected_enough'});
            }
          }
        }catch(e){ console.log('disconnect sync error', e.message); }
      }
      
      scheduleReconnectCheck(roomId, userId, _username);
      
    }catch(e){ console.log('disconnect error', e.message); }
  }

});

// ===== AUTO CLEANUP: XÓA PHÒNG TRỐNG + PHÒNG CŨ KẸT =====
async function cleanupEmptyRooms(){
  try{
    const {data: allRooms} = await supabase.from('rooms').select('id, created_at, updated_at, status').neq('status','finished').limit(150);
    if(!allRooms || allRooms.length===0) return;
    const now = Date.now();
    
    for(const room of allRooms){
      if(room.id && room.id.startsWith('SOLO-')) continue;
      const createdAt = new Date(room.created_at);
      const updatedAt = room.updated_at ? new Date(room.updated_at) : createdAt;
      const ageMinutes = (now - createdAt.getTime()) / 1000 / 60;
      const idleMinutes = (now - updatedAt.getTime()) / 1000 / 60;

      // Bỏ qua phòng mới tạo < 3 phút
      if(ageMinutes < 3) continue;

      const {data: players, error} = await supabase.from('room_players').select('id, is_bot').eq('room_id', room.id);
      if(error) continue;
      const total = players ? players.length : 0;
      const realCount = players ? players.filter(p=>!p.is_bot).length : 0;
      const game = activeGames.get(room.id);
      
      // 1. Phòng 0 người -> xóa luôn
      if(total === 0){
        await supabase.from('rooms').delete().eq('id', room.id);
        activeGames.delete(room.id);
        roomWinLimit.delete(room.id);
        roomReservePlayers.delete(room.id);
        console.log(`[CLEANUP] Xóa phòng trống hoàn toàn ${room.id}`);
        continue;
      }
      // 2. Phòng chỉ có bot -> xóa sau 10 phút idle
      if(realCount === 0){
        if(!game || !game.isDrawing){
          if(idleMinutes > 10){
            await supabase.from('room_players').delete().eq('room_id', room.id);
            await supabase.from('rooms').delete().eq('id', room.id);
            activeGames.delete(room.id);
            roomWinLimit.delete(room.id);
            roomReservePlayers.delete(room.id);
            console.log(`[CLEANUP] Xóa phòng không có người thật ${room.id}`);
          }
        }
        continue;
      }
      // 3. FIX: Phong waiting chi don khi KHONG CON AI (realCount===0).
      // Truoc day realCount==1 + >90p cung bi xoa het room_players -> mat phong + mat ve.
      // Gio giu nguyen seat/ve, nguoi choi 1 minh doi van sau van vao lai duoc.
      if(room.status === 'waiting' && ageMinutes > 90 && realCount === 0){
        await supabase.from('room_players').delete().eq('room_id', room.id);
        await supabase.from('rooms').update({status:'finished'}).eq('id', room.id);
        // hoặc delete hẳn:
        // await supabase.from('rooms').delete().eq('id', room.id);
        console.log(`[CLEANUP] Dọn phòng chờ kẹt >90p ${room.id} (${realCount} người)`);
        continue;
      }
      // 4. Phòng đang playing nhưng không có trong activeGames (server restart) và idle > 30p -> finished
      if(room.status === 'playing' && !game && idleMinutes > 30){
        await supabase.from('rooms').update({status:'finished'}).eq('id', room.id);
        console.log(`[CLEANUP] Kết thúc phòng playing kẹt ${room.id} (không có game trong RAM)`);
      }
    }
  }catch(e){
    console.log('[CLEANUP-JOB] error', e.message);
  }
}
// Chạy mỗi 1 phút
setInterval(cleanupEmptyRooms, 60*1000);
// Chạy ngay sau khi khởi động 10s
setTimeout(cleanupEmptyRooms, 10000);



// ===== MODULAR GAMES API - DÙNG CHUNG VÍ =====
app.get('/api/modules/list', async (req,res)=>{
  try{
    const games = await fetchGameModulesFromDrive();
    res.json({ok:true, games, count: games.length, timestamp:new Date().toISOString()});
  }catch(e){ res.status(500).json({ok:false, error:e.message}); }
});
app.post('/api/modules/refresh', async(req,res)=>{
  cachedGameList=null; cachedGameListTime=0;
  const games = await fetchGameModulesFromDrive();
  res.json({ok:true, games});
});
app.get('/api/modules/:id', async(req,res)=>{
  const {id}=req.params;
  if(id==='loto') return res.json({ok:true, isBuiltIn:true, id:'loto'});
  try{
    const html = await loadGameHtmlFromDrive(id);
    if(!html) return res.status(404).json({ok:false, error:'Game not found'});
    res.json({ok:true, fileId:id, html, size: html.length});
  }catch(e){ res.status(500).json({ok:false, error:e.message}); }
});
app.get('/api/modules/:id/raw', async(req,res)=>{
  const {id}=req.params;
  if(id==='loto') return res.status(400).send('Built-in game');
  let html = await loadGameHtmlFromDrive(id);
  if(!html) return res.status(404).send('Game not found: '+id);
  html = injectWalletBridgeForSupabase(html, id);
  res.set('Content-Type','text/html'); res.send(html);
});

// ===== WALLET API DÙNG CHUNG CHO MỌI GAME MODULE =====
app.post('/api/game/bet', async(req,res)=>{
  const {userId, gameId, amount, roomId, description, isDemo} = req.body;
  if(!userId||!amount) return res.status(400).json({ok:false, error:'Missing userId/amount'});
  try{
    const result = await deductBalanceSupabase(userId, amount, gameId, roomId, description||`Cược ${amount} ${gameId}`);
    res.json({ok:true, ...result});
  }catch(e){ res.status(400).json({ok:false, error:e.message}); }
});
app.post('/api/game/reward', async(req,res)=>{
  const {userId, gameId, amount, roomId, description, isDemo} = req.body;
  if(!userId||!amount) return res.status(400).json({ok:false});
  try{
    // Anti-hack: giới hạn reward không vượt quá bet*5 nếu không có roomId hợp lệ
    let finalAmount = Number(amount);
    if(!roomId && finalAmount>50000) finalAmount = 50000;
    const result = await addRewardSupabase(userId, finalAmount, gameId, roomId, description||`Thắng ${finalAmount} ${gameId}`, isDemo);
    res.json({ok:true, ...result, amount:finalAmount});
  }catch(e){ res.status(400).json({ok:false, error:e.message}); }
});

app.post('/api/wallet/bet', async (req,res)=>{
  const {userId, amount, mode, gameId, roomId, description} = req.body;
  const betAmount = Number(amount);
  if(!userId||!betAmount) return res.status(400).json({ok:false, error:'Missing userId/amount'});
  try{
    // mode real/demo
    const isDemo = (mode==='demo');
    const result = await deductBalanceSupabase(userId, betAmount, gameId||'caro', roomId, description||`Cược ${betAmount} ${gameId||'caro'}`);
    // result already contains balance, demo_balance
    // adjust to return newBalance based on mode
    const newBalance = isDemo ? result.demo_balance : result.balance;
    res.json({ok:true, ...result, newBalance, balance: result.balance, demo_balance: result.demo_balance, demoBalance: result.demo_balance, realBalance: result.balance});
  }catch(e){ res.status(400).json({ok:false, error:e.message}); }
});

app.post('/api/wallet/win', async (req,res)=>{
  const {userId, amount, mode, gameId, roomId, description} = req.body;
  const winAmount = Number(amount);
  if(!userId||!winAmount) return res.status(400).json({ok:false});
  try{
    const isDemo = (mode==='demo');
    let finalAmount = winAmount;
    if(!roomId && finalAmount>50000) finalAmount = 50000;
    const result = await addRewardSupabase(userId, finalAmount, gameId||'caro', roomId, description||`Thắng ${finalAmount} ${gameId||'caro'}`, isDemo);
    const newBalance = isDemo ? result.demo_balance : result.balance;
    res.json({ok:true, ...result, newBalance, balance: result.balance, demo_balance: result.demo_balance});
  }catch(e){ res.status(400).json({ok:false, error:e.message}); }
});




app.get('/api/game/history/:userId', async(req,res)=>{
  const {userId}=req.params;
  const {data} = await supabase.from('transactions').select('*').eq('user_id', userId).order('created_at',{ascending:false}).limit(30);
  res.json({ok:true, history: data||[]});
});


app.get('/', (req,res)=> res.send('Loto Online Backend Running - Demo Balance + Withdraw + Admin System - Updated Demo Win Logic'));

const PORT = process.env.PORT || 3000;
server.listen(PORT, ()=> console.log('Server running on '+PORT));
