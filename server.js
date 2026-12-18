'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer, WebSocket } = require('ws');

const PORT = Number(process.env.PORT || 3000);
const HOST = '0.0.0.0';
const INDEX = path.join(__dirname, 'index.html');
const MAX_ROOMS = 300;
const ROOM_IDLE_TTL_MS = 30 * 60 * 1000;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const rooms = new Map();
const clients = new Map();

function send(ws, data) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  if (ws.bufferedAmount > 512 * 1024) {
    try { ws.close(1013, 'Slow connection'); } catch (_) {}
    return false;
  }
  try { ws.send(JSON.stringify(data)); return true; } catch (_) { return false; }
}
function makeCode() {
  let code;
  do { code = Array.from({length:6}, () => CODE_CHARS[crypto.randomInt(0,CODE_CHARS.length)]).join(''); }
  while (rooms.has(code));
  return code;
}
function safeInt(v,min,max,fallback=min) {
  const n=Number(v); return Number.isInteger(n)&&n>=min&&n<=max?n:fallback;
}
function finite(v,min,max,fallback=0) {
  const n=Number(v); return Number.isFinite(n)?Math.max(min,Math.min(max,n)):fallback;
}
function clearMembership(ws) {
  const m=clients.get(ws); if(m){m.code=null;m.slot=null;}
}
function leave(ws, notifyPeer=true) {
  const meta=clients.get(ws); if(!meta)return;
  clients.delete(ws);
  if(!meta.code||meta.slot===null)return;
  const room=rooms.get(meta.code); if(!room)return;
  const slot=meta.slot;
  room.sockets[slot]=null; room.players[slot]=null; room.lastActivity=Date.now();
  const peer=room.sockets[1-slot];
  if(peer&&notifyPeer)send(peer,{type:'peer-left'});
  if(!room.sockets.some(Boolean)){rooms.delete(room.code);return;}
  if(slot===0&&peer){rooms.delete(room.code);clearMembership(peer);}
}
function expireRoom(code) {
  const room=rooms.get(code); if(!room)return;
  rooms.delete(code);
  for(const ws of room.sockets)if(ws){
    clearMembership(ws);
    send(ws,{type:'error',message:'La stanza è scaduta per inattività. Creane una nuova.'});
    try{ws.close(4001,'Room expired');}catch(_){}
  }
}

const server=http.createServer((req,res)=>{
  const pathname=new URL(req.url,'http://localhost').pathname;
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','strict-origin-when-cross-origin');
  if(req.method==='GET'&&pathname==='/health'){
    let waiting=0,active=0;
    for(const room of rooms.values()){if(room.sockets[0]&&room.sockets[1])active++;else waiting++;}
    res.writeHead(200,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});
    return res.end(JSON.stringify({ok:true,service:'monster-fighter-duel',rooms:rooms.size,waitingRooms:waiting,activeRooms:active,connectedPlayers:clients.size}));
  }
  const staticFiles={
    '/manifest.webmanifest':{file:path.join(__dirname,'manifest.webmanifest'),type:'application/manifest+json; charset=utf-8'},
    '/sw.js':{file:path.join(__dirname,'sw.js'),type:'application/javascript; charset=utf-8'},
    '/icon.svg':{file:path.join(__dirname,'icon.svg'),type:'image/svg+xml'}
  };
  if(req.method==='GET'&&staticFiles[pathname]){
    const asset=staticFiles[pathname];
    fs.readFile(asset.file,(err,body)=>{
      if(err){res.writeHead(404,{'content-type':'text/plain; charset=utf-8'});return res.end('Asset not found');}
      const headers={'content-type':asset.type,'cache-control':'no-cache'};
      if(pathname==='/sw.js')headers['service-worker-allowed']='/';
      res.writeHead(200,headers);res.end(body);
    });
    return;
  }
  if(req.method==='GET'&&(pathname==='/'||pathname==='/index.html'||pathname==='/game')){
    fs.readFile(INDEX,(err,body)=>{
      if(err){res.writeHead(500,{'content-type':'text/plain; charset=utf-8'});return res.end('Game file missing.');}
      res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-cache'});res.end(body);
    }); return;
  }
  res.writeHead(404,{'content-type':'text/plain; charset=utf-8'});res.end('Not found');
});

const wss=new WebSocketServer({noServer:true,maxPayload:12*1024,perMessageDeflate:false});
server.on('upgrade',(req,socket,head)=>{
  if(new URL(req.url,'http://localhost').pathname!=='/ws'){
    socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');socket.destroy();return;
  }
  wss.handleUpgrade(req,socket,head,ws=>wss.emit('connection',ws,req));
});

wss.on('connection',ws=>{
  const meta={code:null,slot:null,lastState:0,lastAttack:0,lastSuper:0,lastHitConfirm:0,alive:true};
  clients.set(ws,meta);
  ws.on('pong',()=>{meta.alive=true;});
  ws.on('message',raw=>{
    let msg;try{msg=JSON.parse(raw.toString());}catch(_){send(ws,{type:'error',message:'Messaggio non valido.'});return;}
    if(!msg||typeof msg.type!=='string')return;
    const now=Date.now();

    if(msg.type==='create'){
      if(meta.code)return send(ws,{type:'error',message:'Sei già in una stanza.'});
      if(rooms.size>=MAX_ROOMS)return send(ws,{type:'error',message:'Il server è momentaneamente pieno. Riprova tra poco.'});
      const character=safeInt(msg.character,0,30,0),map=safeInt(msg.map,0,4,0),code=makeCode();
      const room={code,map,players:[{character},null],sockets:[ws,null],createdAt:now,lastActivity:now};
      rooms.set(code,room);meta.code=code;meta.slot=0;
      send(ws,{type:'created',code});send(ws,{type:'waiting',code});return;
    }
    if(msg.type==='join'){
      if(meta.code)return send(ws,{type:'error',message:'Sei già in una stanza.'});
      const code=String(msg.code||'').toUpperCase().replace(/[^A-Z0-9]/g,'');
      if(code.length!==6)return send(ws,{type:'error',message:'Il codice deve contenere 6 caratteri.'});
      const room=rooms.get(code);
      if(!room)return send(ws,{type:'error',message:'Stanza non trovata. Controlla il codice.'});
      if(room.sockets[1])return send(ws,{type:'error',message:'Questa stanza è già piena.'});
      if(!room.sockets[0]||room.sockets[0].readyState!==WebSocket.OPEN){rooms.delete(code);return send(ws,{type:'error',message:'Il creatore ha lasciato la stanza.'});}
      const character=safeInt(msg.character,0,30,0);
      room.players[1]={character};room.sockets[1]=ws;room.lastActivity=now;meta.code=code;meta.slot=1;
      const players=room.players.map(p=>p?{character:p.character}:null);
      room.sockets.forEach((client,slot)=>send(client,{type:'ready',code,map:room.map,slot,players}));return;
    }
    if(!meta.code||meta.slot===null)return send(ws,{type:'error',message:'Prima crea o entra in una stanza.'});
    const room=rooms.get(meta.code);
    if(!room||!room.sockets[1-meta.slot])return send(ws,{type:'error',message:'L’altro giocatore non è collegato.'});
    const peer=room.sockets[1-meta.slot];room.lastActivity=now;

    if(msg.type==='state'){
      if(now-meta.lastState<25)return;meta.lastState=now;
      const s=msg.data&&typeof msg.data==='object'?msg.data:{};
      const data={
        x:finite(s.x,20,1180),y:finite(s.y,30,735),hp:finite(s.hp,0,200),lhp:finite(s.lhp,0,200),
        m:finite(s.m,0,100),ammo:safeInt(s.ammo,0,3,0),re:finite(s.re,0,10),d:finite(s.d,-1,1,1),
        atk:finite(s.atk,0,2),dash:finite(s.dash,0,2),an:finite(s.an,-100,100),tick:finite(s.tick,-1,2),
        stun:finite(s.stun,0,5),ice:finite(s.ice,0,5),slow:finite(s.slow,0,5),quiet:finite(s.quiet,0,30),
        ax:finite(s.ax,-1,1),ay:finite(s.ay,-1,1)
      };
      send(peer,{type:'state',data});return;
    }
    if(msg.type==='attack'){
      const kind=msg.kind==='super'?'super':msg.kind==='normal'?'normal':null;if(!kind)return;
      const cooldown=kind==='super'?350:170,key=kind==='super'?'lastSuper':'lastAttack';
      if(now-meta[key]<cooldown)return;meta[key]=now;
      send(peer,{type:'attack',kind,angle:finite(msg.angle,-Math.PI*4,Math.PI*4),x:finite(msg.x,20,1180),y:finite(msg.y,30,735)});return;
    }
    if(msg.type==='hit-confirm'){
      if(now-meta.lastHitConfirm<25)return;meta.lastHitConfirm=now;
      send(peer,{type:'hit-confirm',amount:finite(msg.amount,0,80),heal:finite(msg.heal,0,10)});return;
    }
    if(msg.type==='result'){send(peer,{type:'result'});return;}
    if(msg.type==='leave'){leave(ws,true);return;}
  });
  ws.on('close',()=>leave(ws,true));ws.on('error',()=>leave(ws,true));
});

const heartbeat=setInterval(()=>{
  for(const ws of wss.clients){
    const meta=clients.get(ws);if(!meta)continue;
    if(!meta.alive){leave(ws,true);try{ws.terminate();}catch(_){}continue;}
    meta.alive=false;try{ws.ping();}catch(_){leave(ws,true);}
  }
},25000);
const roomSweep=setInterval(()=>{
  const now=Date.now();for(const [code,room] of rooms)if(now-room.lastActivity>ROOM_IDLE_TTL_MS)expireRoom(code);
},60000);
server.listen(PORT,HOST,()=>console.log(`Monster Fighter online server listening on ${HOST}:${PORT}`));
function shutdown(){
  clearInterval(heartbeat);clearInterval(roomSweep);
  for(const ws of wss.clients)try{ws.close(1001,'Server restarting');}catch(_){}
  server.close(()=>process.exit(0));setTimeout(()=>process.exit(1),8000).unref();
}
process.on('SIGTERM',shutdown);process.on('SIGINT',shutdown);
