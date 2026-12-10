import { getDatabase } from "@netlify/database";
import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";

const db = getDatabase();
const OWNER_EMAIL = (process.env.OWNER_EMAIL || "dominickh112004@gmail.com").trim().toLowerCase();
const APP_URL = (process.env.APP_URL || process.env.URL || "https://redwood-grill.netlify.app").replace(/\\/$/, "");
const SESSION_COOKIE = "rg_session";
const SESSION_MS = 8 * 60 * 60 * 1000;
const menuPromise = readFile(new URL("./menu.json", import.meta.url), "utf8").then(JSON.parse);

function json(data, status=200, headers={}) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type":"application/json; charset=utf-8", "cache-control":"no-store", ...headers } });
}
function cookieValue(request, name) {
  const raw=request.headers.get("cookie")||"";
  for (const part of raw.split(";")) { const i=part.indexOf("="); if(i>0 && part.slice(0,i).trim()===name) return decodeURIComponent(part.slice(i+1).trim()); }
  return null;
}
function setCookie(value, maxAge=SESSION_MS/1000) {
  return `${SESSION_COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}
function clearCookie() { return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`; }
function randomHex(bytes=32) { return crypto.randomBytes(bytes).toString("hex"); }
function hash(value) { return crypto.createHash("sha256").update(value).digest("hex"); }
async function currentSession(request) {
  const raw=cookieValue(request,SESSION_COOKIE); if(!raw) return null;
  const {rows}=await db.pool.query("SELECT s.session_hash,s.user_id,s.csrf_token,s.expires_at,u.email,u.username,u.role FROM sessions s LEFT JOIN users u ON u.id=s.user_id WHERE s.session_hash=$1 AND s.expires_at>NOW()",[hash(raw)]);
  return rows[0]||null;
}
async function createSession(userId=null) {
  const raw=randomHex(),csrf=randomHex(),expires=new Date(Date.now()+SESSION_MS);
  await db.pool.query("INSERT INTO sessions(session_hash,user_id,csrf_token,expires_at) VALUES($1,$2,$3,$4)",[hash(raw),userId,csrf,expires]);
  return {raw,csrf};
}
async function requireCsrf(request, session) {
  const supplied=request.headers.get("x-csrf-token");
  return Boolean(session && supplied && supplied===session.csrf_token);
}
async function bodyJson(request) { try { return await request.json(); } catch { return {}; } }
function clientKey(request, route) {
  const ip=request.headers.get("x-nf-client-connection-ip")||request.headers.get("x-forwarded-for")?.split(",")[0]?.trim()||"unknown";
  return hash(`${route}:${ip}`);
}
async function rateLimit(request, route, limit, windowSeconds) {
  const now=Math.floor(Date.now()/1000),start=Math.floor(now/windowSeconds)*windowSeconds,key=clientKey(request,route);
  const {rows}=await db.pool.query(`INSERT INTO rate_limits(bucket_key,window_start,request_count) VALUES($1,$2,1)
    ON CONFLICT(bucket_key,window_start) DO UPDATE SET request_count=rate_limits.request_count+1
    RETURNING request_count`,[key,start]);
  return rows[0].request_count<=limit;
}
async function stripeRequest(path, method="GET", form=null) {
  const key=process.env.STRIPE_SECRET_KEY||"";
  if(!key.startsWith("sk_live_")&&!key.startsWith("rk_live_")) throw new Error("A Stripe Live secret or restricted key must be configured in Netlify. Test keys are not accepted.");
  const headers={Authorization:`Bearer ${key}`,"Stripe-Version":"2026-11-18.endive"};
  const options={method,headers};
  if(form){headers["Content-Type"]="application/x-www-form-urlencoded";options.body=new URLSearchParams(form);}
  const response=await fetch(`https://api.stripe.com/v1/${path}`,options),data=await response.json();
  if(!response.ok) throw new Error(data?.error?.message||"Stripe request failed.");
  return data;
}
async function allStripe(endpoint) {
  const items=[]; let cursor;
  do { const q=new URLSearchParams({limit:"100"});if(cursor)q.set("starting_after",cursor);const page=await stripeRequest(`${endpoint}?${q}`);items.push(...page.data);cursor=page.has_more?page.data.at(-1)?.id:null; } while(cursor);
  return items;
}
function verifyStripe(raw, signature, secret) {
  if(!signature||!secret) return false;
  const parts=Object.fromEntries(signature.split(",").map(x=>x.split("=",2)));
  const ts=parts.t, sig=parts.v1;
  if(!ts||!sig||Math.abs(Date.now()/1000-Number(ts))>300) return false;
  const expected=crypto.createHmac("sha256",secret).update(`${ts}.`).update(raw).digest("hex");
  const a=Buffer.from(expected,"hex"),b=Buffer.from(sig,"hex");
  return a.length===b.length&&crypto.timingSafeEqual(a,b);
}
async function webhook(request) {
  const raw=Buffer.from(await request.arrayBuffer());
  if(!verifyStripe(raw,request.headers.get("stripe-signature"),process.env.STRIPE_WEBHOOK_SECRET)) return new Response("Invalid webhook signature",{status:400});
  let event;try{event=JSON.parse(raw.toString("utf8"));}catch{return new Response("Invalid event body",{status:400});}
  const client=await db.pool.connect();
  try {
    await client.query("BEGIN");
    const inserted=await client.query("INSERT INTO stripe_events(event_id,event_type) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING event_id",[event.id,event.type]);
    if(!inserted.rowCount){await client.query("COMMIT");return json({received:true,duplicate:true});}
    if(["checkout.session.completed","checkout.session.async_payment_succeeded"].includes(event.type)){
      const s=event.data?.object;
      if(s?.payment_status==="paid"&&s?.metadata?.purpose==="redwood_grill_startup_fundraiser"){
        await client.query("INSERT INTO donations(checkout_session_id,payment_intent_id,amount_cents,currency,donor_email,paid_at) VALUES($1,$2,$3,$4,$5,NOW()) ON CONFLICT(checkout_session_id) DO NOTHING",
          [s.id,typeof s.payment_intent==="string"?s.payment_intent:null,Number(s.amount_total||0),String(s.currency||"usd"),s.customer_details?.email||s.customer_email||null]);
      }
    }
    await client.query("COMMIT");return json({received:true});
  } catch(e) { await client.query("ROLLBACK");console.error("Stripe webhook processing failed",e);return new Response("Webhook processing failed",{status:500}); }
  finally { client.release(); }
}
async function handler(request) {
  const url=new URL(request.url),path=url.pathname,method=request.method.toUpperCase();
  if(path==="/api/stripe/webhook"&&method==="POST") return webhook(request);
  let session=await currentSession(request);
  if(path==="/api/csrf"&&method==="GET"){
    if(!session){const s=await createSession();return json({token:s.csrf},{200:{},headers:{}}).then?new Response(JSON.stringify({token:s.csrf}),{headers:{"content-type":"application/json","cache-control":"no-store","set-cookie":setCookie(s.raw)}}):json({token:s.csrf});}
    return json({token:session.csrf_token});
  }
  if(path==="/api/status"&&method==="GET") return json({user:session?.user_id?{id:session.user_id,email:session.email,username:session.username,role:session.role}:null,foodOrderingEnabled:false,menuPurchasesEnabled:false,fundraiserPaymentsEnabled:Boolean(process.env.STRIPE_WEBHOOK_SECRET&&(process.env.STRIPE_SECRET_KEY||"").match(/^(sk_live_|rk_live_)/)),stripeConfigured:Boolean(process.env.STRIPE_WEBHOOK_SECRET&&(process.env.STRIPE_SECRET_KEY||"").match(/^(sk_live_|rk_live_)/))});
  if(path==="/api/menu"&&method==="GET") return json({items:await menuPromise,available:false,message:"Coming soon — Redwood Grill is not yet open."});
  if(path==="/api/fundraiser/summary"&&method==="GET"){
    const {rows}=await db.pool.query("SELECT COUNT(*)::int AS contributions,COALESCE(SUM(amount_cents),0)::bigint AS raised_cents FROM donations");
    return json({...rows[0],goal_cents:null,verified:true});
  }
  const mutating=["POST","PUT","PATCH","DELETE"].includes(method);
  if(mutating && !await requireCsrf(request,session)) return json({error:"Security token expired. Refresh and try again."},403);
  if(path==="/api/register"&&method==="POST"){
    if(!await rateLimit(request,"register",12,900)) return json({error:"Too many attempts. Please try again later."},429);
    const b=await bodyJson(request),email=String(b.email||"").trim().toLowerCase(),username=String(b.username||"").trim(),password=String(b.password||"");
    if(!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email)) return json({error:"Enter a valid email."},400);
    if(username.length<3||username.length>24||!/^[a-zA-Z0-9_.-]+$/.test(username)) return json({error:"Username must be 3–24 characters and use letters, numbers, dots, dashes, or underscores."},400);
    if(password.length<12||password.length>128) return json({error:"Password must be at least 12 characters."},400);
    const passwordHash=await bcrypt.hash(password,12),role=email===OWNER_EMAIL?"owner":"customer";
    try {
      const r=await db.pool.query("INSERT INTO users(email,username,password_hash,role) VALUES($1,$2,$3,$4) RETURNING id,email,username,role",[email,username,passwordHash,role]);
      if(session) await db.pool.query("DELETE FROM sessions WHERE session_hash=$1",[session.session_hash]);
      const s=await createSession(r.rows[0].id);
      return json({user:r.rows[0],csrfToken:s.csrf},{201,headers:{"set-cookie":setCookie(s.raw)}});
    } catch(e) { if(e.code==="23505") return json({error:"That email or username is already registered."},409); throw e; }
  }
  if(path==="/api/login"&&method==="POST"){
    if(!await rateLimit(request,"login",12,900)) return json({error:"Too many attempts. Please try again later."},429);
    const b=await bodyJson(request),identifier=String(b.identifier||"").trim(),password=String(b.password||"");
    const r=await db.pool.query("SELECT id,email,username,role,password_hash FROM users WHERE LOWER(email)=LOWER($1) OR LOWER(username)=LOWER($1) LIMIT 1",[identifier]);
    const u=r.rows[0];if(!u||!(await bcrypt.compare(password,u.password_hash))) return json({error:"Email/username or password is incorrect."},401);
    if(session) await db.pool.query("DELETE FROM sessions WHERE session_hash=$1",[session.session_hash]);
    const s=await createSession(u.id);
    return json({user:{id:u.id,email:u.email,username:u.username,role:u.role},csrfToken:s.csrf},{200,headers:{"set-cookie":setCookie(s.raw)}});
  }
  if(path==="/api/logout"&&method==="POST"){
    if(!session) return json({ok:true},{200,headers:{"set-cookie":clearCookie()}});
    await db.pool.query("DELETE FROM sessions WHERE session_hash=$1",[session.session_hash]);
    return json({ok:true},{200,headers:{"set-cookie":clearCookie()}});
  }
  if(path==="/api/fundraiser/checkout"&&method==="POST"){
    if(!await rateLimit(request,"fundraiser-checkout",8,3600)) return json({error:"Too many checkout attempts. Please try again later."},429);
    const b=await bodyJson(request),amount=Number(b.amountCents);
    if(!Number.isInteger(amount)||amount<500||amount>500000) return json({error:"Choose a contribution between $5 and $5,000."},400);
    if(!process.env.STRIPE_WEBHOOK_SECRET||!/^((sk|rk)_live_)/.test(process.env.STRIPE_SECRET_KEY||"")) return json({error:"Fundraiser payments are not live yet. Configure the Live Stripe key and webhook secret in Netlify."},503);
    try {
      const form={mode:"payment","line_items[0][price_data][currency]":"usd","line_items[0][price_data][unit_amount]":String(amount),"line_items[0][price_data][product_data][name]":"Redwood Grill Startup Fundraiser Contribution","line_items[0][price_data][product_data][description]":"Voluntary contribution toward Redwood Grill startup costs. Not tax-deductible; no goods, equity, or financial return are provided.","line_items[0][quantity]":"1",success_url:`${APP_URL}/?fundraiser=success`,cancel_url:`${APP_URL}/?fundraiser=cancelled`,submit_type:"donate","metadata[purpose]":"redwood_grill_startup_fundraiser","metadata[fundraiser]":"redwood_grill_startup"};
      const checkout=await stripeRequest("checkout/sessions","POST",form);return json({url:checkout.url});
    } catch(e) { return json({error:e.message},502); }
  }
  if(path.startsWith("/api/admin/")){
    if(!session?.user_id||session.role!=="owner"||String(session.email).toLowerCase()!==OWNER_EMAIL) return json({error:"Owner access only."},403);
    if(path==="/api/admin/fundraiser"&&method==="GET"){
      const [rows,total]=await Promise.all([db.pool.query("SELECT id,amount_cents,currency,donor_email,paid_at FROM donations ORDER BY id DESC LIMIT 100"),db.pool.query("SELECT COUNT(*)::int AS count,COALESCE(SUM(amount_cents),0)::bigint AS raised_cents FROM donations")]);
      return json({total:total.rows[0],contributions:rows.rows});
    }
    if(path==="/api/admin/catalog"&&method==="GET"){
      try { const [products,prices]=await Promise.all([allStripe("products"),allStripe("prices")]);return json({items:products.map(p=>({...p,prices:prices.filter(x=>x.product===p.id)}))});}
      catch(e){return json({error:e.message},502);}
    }
    if(path==="/api/admin/sync"&&method==="POST"){
      try { const [p,pr]=await Promise.all([allStripe("products"),allStripe("prices")]);await db.pool.query("INSERT INTO catalog_sync(id,synced_at,product_count,price_count) VALUES(1,NOW(),$1,$2) ON CONFLICT(id) DO UPDATE SET synced_at=NOW(),product_count=EXCLUDED.product_count,price_count=EXCLUDED.price_count",[p.length,pr.length]);return json({ok:true,products:p.length,prices:pr.length});}
      catch(e){return json({error:e.message},502);}
    }
    if(path==="/api/admin/prices"&&method==="POST"){
      const b=await bodyJson(request),product=String(b.product||""),amount=Number(b.amountCents),nickname=String(b.nickname||"").slice(0,60);
      if(!/^prod_[A-Za-z0-9]+$/.test(product)||!Number.isInteger(amount)||amount<50||amount>1000000) return json({error:"Invalid product or price."},400);
      try { const price=await stripeRequest("prices","POST",{product,currency:"usd",unit_amount:String(amount),active:"false",nickname});return json({price},201);}
      catch(e){return json({error:e.message},502);}
    }
  }
  return json({error:"API route not found."},404);
}

export default async (request) => {
  try { return await handler(request); }
  catch(error) { console.error("Redwood Grill API error:",error);return json({error:"The server could not complete that request. Please try again."},500); }
};
export const config = { path: "/api/*" };
