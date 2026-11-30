'use strict';
const http = require('node:http');
const crypto = require('node:crypto');
const PORT = process.env.PORT || 10000;
const ORIGINS = new Set(['https://newsmatch-usc.onrender.com','https://www.newsmatch-usc.onrender.com','http://localhost:3000','http://127.0.0.1:3000']);
const participants = new Map();
const buckets = new Map();
const MAX_AGE = 24*60*60*1000;
function key(token){return crypto.createHash('sha256').update(token).digest('hex');}
function tokenValid(token){return typeof token==='string' && /^[a-f0-9-]{32,72}$/i.test(token);}
function respond(res,code,data,origin){res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Access-Control-Allow-Origin':origin,'Vary':'Origin','Access-Control-Allow-Methods':'GET, POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data));}
function cleanup(){const now=Date.now();for(const [id,p] of participants){if(now-p.updatedAt>MAX_AGE){participants.delete(id);if(p.peer){const peer=participants.get(p.peer);if(peer){peer.peer=null;peer.messages=[];peer.updatedAt=now;peer.notice='Your match disconnected. You can wait for another person.';}}}}}
function pairUp(){const pending=[...participants.values()].filter(p=>!p.peer&&!p.left&&Date.now()-p.updatedAt<90000).sort((a,b)=>a.joinedAt-b.joinedAt);for(const a of pending){if(a.peer)continue;const b=pending.find(x=>x!==a&&!x.peer&&!x.left&&x.score===a.score);if(!b)continue;a.peer=b.id;b.peer=a.id;a.messages=[];b.messages=[];a.notice='match';b.notice='match';a.updatedAt=b.updatedAt=Date.now();}}
function status(p){if(!p)return {state:'not_joined'};const peer=p.peer&&participants.get(p.peer);if(p.peer&&!peer){p.peer=null;p.messages=[];}return {state:p.left?'left':peer?'matched':'waiting',score:p.score,paired:!!peer,notice:p.notice||'',messages:p.messages.slice(-70).map(m=>({id:m.id,text:m.text,mine:m.sender===p.id,at:m.at})),anonymous:true};}
function limit(req,res,id,origin){const now=Date.now(),entry=buckets.get(id)||{n:0,at:now};if(now-entry.at>60000){entry.n=0;entry.at=now;}entry.n++;buckets.set(id,entry);if(entry.n>90){respond(res,429,{error:'Too many requests. Try again shortly.'},origin);return true;}return false;}
const server=http.createServer(async(req,res)=>{
 const origin=req.headers.origin||'';
 const allowed=!origin||ORIGINS.has(origin);
 if(req.method==='OPTIONS'){if(!allowed){res.writeHead(403);res.end();return;}res.writeHead(204,{'Access-Control-Allow-Origin':origin||'https://newsmatch-usc.onrender.com','Access-Control-Allow-Methods':'GET,POST,OPTIONS','Access-Control-Allow-Headers':'Content-Type','Vary':'Origin'});res.end();return;}
 const corsOrigin=origin||'https://newsmatch-usc.onrender.com';
 if(!allowed){respond(res,403,{error:'Origin not allowed'},corsOrigin);return;}
 const url=new URL(req.url,'http://localhost');
 if(url.pathname==='/health'){respond(res,200,{ok:true,online:true,storage:'temporary',notice:'Free servers may restart, clearing active chats.'},corsOrigin);return;}
 if(!url.pathname.startsWith('/api/')){respond(res,404,{error:'Not found'},corsOrigin);return;}
 cleanup();
 if(limit(req,res,req.socket.remoteAddress||'unknown',corsOrigin))return;
 let body={};
 if(req.method==='POST'){
  try{let payload='';for await(const chunk of req){payload+=chunk;if(payload.length>3500)throw Error('Payload too large');}body=JSON.parse(payload||'{}');}catch{respond(res,400,{error:'Invalid request'},corsOrigin);return;}
 }
 const token=req.method==='GET'?url.searchParams.get('token'):body.token;
 if(!tokenValid(token)){respond(res,400,{error:'Invalid session token'},corsOrigin);return;}
 const id=key(token),existing=participants.get(id);
 if(req.method==='POST'&&url.pathname==='/api/join'){
  if(!Number.isInteger(body.score)||body.score<0||body.score>8){respond(res,400,{error:'Invalid score'},corsOrigin);return;}
  if(existing&&existing.score!==body.score){respond(res,409,{error:'This session is already linked to a different score.'},corsOrigin);return;}
  if(!existing){participants.set(id,{id,score:body.score,joinedAt:Date.now(),updatedAt:Date.now(),peer:null,messages:[],left:false,notice:''});}
  else {existing.left=false;existing.updatedAt=Date.now();}
  pairUp();respond(res,200,status(participants.get(id)),corsOrigin);return;
 }
 if(!existing){respond(res,404,{error:'Session not active. Rejoin to find a match.'},corsOrigin);return;}
 existing.updatedAt=Date.now();
 if(req.method==='GET'&&url.pathname==='/api/status'){pairUp();respond(res,200,status(existing),corsOrigin);return;}
 if(req.method==='POST'&&url.pathname==='/api/leave'){
  const peer=existing.peer&&participants.get(existing.peer);
  if(peer){peer.peer=null;peer.messages=[];peer.notice='Your partner left the chat. You can find a new match.';}
  participants.delete(id);pairUp();respond(res,200,{state:'left'},corsOrigin);return;
 }
 if(req.method==='POST'&&url.pathname==='/api/message'){
  const peer=existing.peer&&participants.get(existing.peer);
  if(!peer){respond(res,409,{error:'You need a matched partner before chatting.'},corsOrigin);return;}
  const message=typeof body.message==='string'?body.message.trim():'';
  if(!message||message.length>600){respond(res,400,{error:'Messages must be between 1 and 600 characters.'},corsOrigin);return;}
  if(Date.now()-(existing.lastMessage||0)<1200){respond(res,429,{error:'Please slow down between messages.'},corsOrigin);return;}
  const m={id:crypto.randomUUID(),sender:id,text:message,at:new Date().toISOString()};
  existing.messages.push(m);peer.messages.push(m);
  existing.messages=existing.messages.slice(-70);peer.messages=peer.messages.slice(-70);
  existing.lastMessage=Date.now();existing.updatedAt=peer.updatedAt=Date.now();
  respond(res,200,status(existing),corsOrigin);return;
 }
 respond(res,404,{error:'Not found'},corsOrigin);
});
server.listen(PORT,'0.0.0.0',()=>console.log('NewsMatch matching API listening on '+PORT));
