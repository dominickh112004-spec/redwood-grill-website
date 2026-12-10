import express from "express";
import session from "express-session";
import SQLiteStoreFactory from "connect-sqlite3";
import Database from "better-sqlite3";
import bcrypt from "bcryptjs";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "dotenv/config";

const __dirname=path.dirname(fileURLToPath(import.meta.url));
const app=express(), PORT=Number(process.env.PORT||3000);
const OWNER_EMAIL=(process.env.OWNER_EMAIL||"dominickh112004@gmail.com").trim().toLowerCase();
const APP_URL=(process.env.APP_URL||`http://localhost:${PORT}`).replace(/\/$/,"");
const SQLiteStore=SQLiteStoreFactory(session);
const db=new Database(path.join(__dirname,"data","redwood.db"));
db.pragma("journal_mode=WAL");
db.exec(`
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY AUTOINCREMENT,email TEXT NOT NULL UNIQUE COLLATE NOCASE,username TEXT NOT NULL UNIQUE COLLATE NOCASE,password_hash TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'customer',created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS donations(id INTEGER PRIMARY KEY AUTOINCREMENT,checkout_session_id TEXT NOT NULL UNIQUE,payment_intent_id TEXT,amount_cents INTEGER NOT NULL,currency TEXT NOT NULL,donor_email TEXT,paid_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS stripe_events(event_id TEXT PRIMARY KEY,event_type TEXT NOT NULL,received_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS catalog_sync(id INTEGER PRIMARY KEY CHECK(id=1),synced_at TEXT,product_count INTEGER DEFAULT 0,price_count INTEGER DEFAULT 0);
`);

app.disable("x-powered-by");
app.set("trust proxy",1);
app.use(helmet({contentSecurityPolicy:{directives:{defaultSrc:["'self'"],scriptSrc:["'self'"],styleSrc:["'self'","https://fonts.googleapis.com"],fontSrc:["'self'","https://fonts.gstatic.com"],imgSrc:["'self'","data:"],connectSrc:["'self'"],objectSrc:["'none'"],frameAncestors:["'none'"],upgradeInsecureRequests:null}},crossOriginEmbedderPolicy:false}));
app.use(session({store:new SQLiteStore({db:"sessions.db",dir:path.join(__dirname,"data")}),secret:process.env.SESSION_SECRET||"development-only-change-this-secret",resave:false,saveUninitialized:false,cookie:{httpOnly:true,sameSite:"strict",secure:process.env.NODE_ENV==="production",maxAge:8*60*60*1000}}));

function verifyStripeSignature(raw,header,secret){
 if(!header||!secret) return false;
 const parts=Object.fromEntries(header.split(",").map(x=>x.split("=",2)));
 const timestamp=parts.t,signature=parts.v1;
 if(!timestamp||!signature||Math.abs(Date.now()/1000-Number(timestamp))>300) return false;
 const expected=crypto.createHmac("sha256",secret).update(`${timestamp}.${raw}`).digest("hex");
 const a=Buffer.from(expected,"hex"),b=Buffer.from(signature,"hex");
 return a.length===b.length&&crypto.timingSafeEqual(a,b);
}
// Stripe webhook uses raw bytes and signature verification before JSON parsing.
app.post("/api/stripe/webhook",express.raw({type:"application/json"}),(req,res)=>{
 const secret=process.env.STRIPE_WEBHOOK_SECRET;
 if(!verifyStripeSignature(req.body,req.get("stripe-signature"),secret)) return res.status(400).send("Invalid webhook signature");
 let event;
 try{event=JSON.parse(req.body.toString("utf8"));}catch{return res.status(400).send("Invalid event body");}
 const already=db.prepare("SELECT event_id FROM stripe_events WHERE event_id=?").get(event.id);
 if(already) return res.json({received:true,duplicate:true});
 const supported=["checkout.session.completed","checkout.session.async_payment_succeeded"];
 try{
  const saveEvent=db.prepare("INSERT INTO stripe_events(event_id,event_type,received_at) VALUES(?,?,?)");
  const saveDonation=db.prepare("INSERT OR IGNORE INTO donations(checkout_session_id,payment_intent_id,amount_cents,currency,donor_email,paid_at) VALUES(?,?,?,?,?,?)");
  const tx=db.transaction(()=>{
   saveEvent.run(event.id,event.type,new Date().toISOString());
   if(supported.includes(event.type)){
    const s=event.data?.object;
    if(s?.payment_status==="paid" && s?.metadata?.purpose==="redwood_grill_startup_fundraiser"){
     saveDonation.run(s.id,typeof s.payment_intent==="string"?s.payment_intent:null,Number(s.amount_total||0),String(s.currency||"usd"),s.customer_details?.email||s.customer_email||null,new Date().toISOString());
    }
   }
  });
  tx();res.json({received:true});
 }catch(e){console.error("Webhook processing failed:",e.message);res.status(500).send("Webhook processing failed");}
});

app.use(express.json({limit:"25kb"}));
app.use(express.urlencoded({extended:false,limit:"25kb"}));
app.get("/api/csrf",(req,res)=>{if(!req.session.csrf)req.session.csrf=crypto.randomBytes(32).toString("hex");res.json({token:req.session.csrf});});
function csrf(req,res,next){const t=req.get("X-CSRF-Token");if(!t||!req.session.csrf||t!==req.session.csrf)return res.status(403).json({error:"Security token expired. Refresh and try again."});next();}
function me(req){return req.session.userId?db.prepare("SELECT id,email,username,role FROM users WHERE id=?").get(req.session.userId)||null:null;}
function auth(req,res,next){req.user=me(req);if(!req.user)return res.status(401).json({error:"Please sign in first."});next();}
function owner(req,res,next){req.user=me(req);if(!req.user||req.user.role!=="owner"||req.user.email.toLowerCase()!==OWNER_EMAIL)return res.status(403).json({error:"Owner access only."});next();}
const authLimit=rateLimit({windowMs:15*60*1000,limit:12,standardHeaders:true,legacyHeaders:false});
const donationLimit=rateLimit({windowMs:60*60*1000,limit:8,standardHeaders:true,legacyHeaders:false});
const menu=JSON.parse(fs.readFileSync(path.join(__dirname,"data/menu.json"),"utf8"));

app.get("/api/status",(req,res)=>res.json({user:me(req),foodOrderingEnabled:false,menuPurchasesEnabled:false,fundraiserPaymentsEnabled:Boolean(process.env.STRIPE_SECRET_KEY&&process.env.STRIPE_WEBHOOK_SECRET),stripeConfigured:Boolean(process.env.STRIPE_SECRET_KEY&&process.env.STRIPE_WEBHOOK_SECRET)}));
app.get("/api/menu",(req,res)=>res.json({items:menu,available:false,message:"Coming soon — Redwood Grill is not yet open."}));
app.get("/api/fundraiser/summary",(req,res)=>{const r=db.prepare("SELECT COUNT(*) AS contributions,COALESCE(SUM(amount_cents),0) AS raised_cents FROM donations").get();res.json({...r,goal_cents:null,verified:true});});

app.post("/api/register",authLimit,csrf,async(req,res)=>{
 const email=String(req.body.email||"").trim().toLowerCase(),username=String(req.body.username||"").trim(),password=String(req.body.password||"");
 if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return res.status(400).json({error:"Enter a valid email."});
 if(username.length<3||username.length>24||!/^[a-zA-Z0-9_.-]+$/.test(username))return res.status(400).json({error:"Username must be 3–24 characters and use letters, numbers, dots, dashes, or underscores."});
 if(password.length<12||password.length>128)return res.status(400).json({error:"Password must be at least 12 characters."});
 if(db.prepare("SELECT id FROM users WHERE email=? OR username=?").get(email,username))return res.status(409).json({error:"That email or username is already registered."});
 const hash=await bcrypt.hash(password,12),role=email===OWNER_EMAIL?"owner":"customer";
 try{const r=db.prepare("INSERT INTO users(email,username,password_hash,role) VALUES(?,?,?,?)").run(email,username,hash,role);req.session.userId=r.lastInsertRowid;res.status(201).json({user:{email,username,role}});}catch{res.status(409).json({error:"That email or username is already registered."});}
});
app.post("/api/login",authLimit,csrf,async(req,res)=>{
 const id=String(req.body.identifier||"").trim(),pw=String(req.body.password||"");
 const u=db.prepare("SELECT * FROM users WHERE email=? OR username=?").get(id.toLowerCase(),id);
 if(!u||!(await bcrypt.compare(pw,u.password_hash)))return res.status(401).json({error:"Email/username or password is incorrect."});
 await new Promise((ok,no)=>req.session.regenerate(e=>e?no(e):ok()));
 req.session.userId=u.id;req.session.csrf=crypto.randomBytes(32).toString("hex");
 res.json({user:{email:u.email,username:u.username,role:u.role}});
});
app.post("/api/logout",auth,csrf,(req,res)=>req.session.destroy(()=>res.json({ok:true})));

async function stripePost(form){
 const key=process.env.STRIPE_SECRET_KEY;if(!key)throw new Error("Live Stripe server key is not configured.");
 const response=await fetch("https://api.stripe.com/v1/checkout/sessions",{method:"POST",headers:{"Authorization":`Bearer ${key}`,"Content-Type":"application/x-www-form-urlencoded","Stripe-Version":"2026-11-18.endive"},body:new URLSearchParams(form)});
 const data=await response.json();if(!response.ok)throw new Error(data?.error?.message||"Stripe Checkout could not be created.");return data;
}
app.post("/api/fundraiser/checkout",donationLimit,csrf,async(req,res)=>{
 const amount=Number(req.body.amountCents);
 if(!Number.isInteger(amount)||amount<500||amount>500000)return res.status(400).json({error:"Choose a contribution between $5 and $5,000."});
 if(!process.env.STRIPE_SECRET_KEY||!process.env.STRIPE_WEBHOOK_SECRET)return res.status(503).json({error:"Fundraiser payments are not live yet. The Live Stripe key and verified webhook secret must be configured on the website server."});
 try{
  const form={
   mode:"payment",
   "line_items[0][price_data][currency]":"usd",
   "line_items[0][price_data][unit_amount]":String(amount),
   "line_items[0][price_data][product_data][name]":"Redwood Grill Startup Fundraiser Contribution",
   "line_items[0][price_data][product_data][description]":"Voluntary contribution toward Redwood Grill startup costs. Not tax-deductible; no goods, equity, or financial return are provided.",
   "line_items[0][quantity]":"1",
   success_url:`${APP_URL}/?fundraiser=success`,
   cancel_url:`${APP_URL}/?fundraiser=cancelled`,
   submit_type:"donate",
   "metadata[purpose]":"redwood_grill_startup_fundraiser",
   "metadata[fundraiser]":"redwood_grill_startup",
   integration_identifier:"redwood-fundraiser-rg2026a"
  };
  const s=await stripePost(form);res.json({url:s.url});
 }catch(e){res.status(502).json({error:e.message});}
});

// Owner can review only webhook-confirmed contributions.
app.get("/api/admin/fundraiser",owner,(req,res)=>{
 const rows=db.prepare("SELECT id,amount_cents,currency,donor_email,paid_at FROM donations ORDER BY id DESC LIMIT 100").all();
 const total=db.prepare("SELECT COUNT(*) AS count,COALESCE(SUM(amount_cents),0) AS raised_cents FROM donations").get();
 res.json({total,contributions:rows});
});

// Stripe product catalog read and inactive price creation; food checkout and activation routes do not exist.
async function stripeApi(path,method="GET",body){
 const key=process.env.STRIPE_SECRET_KEY;if(!key)throw new Error("Stripe server key not configured.");
 const opt={method,headers:{Authorization:`Bearer ${key}`,"Stripe-Version":"2026-11-18.endive"}};
 if(body){opt.headers["Content-Type"]="application/x-www-form-urlencoded";opt.body=new URLSearchParams(body);}
 const r=await fetch(`https://api.stripe.com/v1/${path}`,opt),d=await r.json();if(!r.ok)throw new Error(d?.error?.message||"Stripe API error");return d;
}
async function all(endpoint){let data=[],cursor;do{const q=new URLSearchParams({limit:"100"});if(cursor)q.set("starting_after",cursor);const p=await stripeApi(`${endpoint}?${q}`);data.push(...p.data);cursor=p.has_more?p.data.at(-1)?.id:null;}while(cursor);return data;}
app.get("/api/admin/catalog",owner,async(req,res)=>{try{const [products,prices]=await Promise.all([all("products"),all("prices")]);res.json({items:products.map(p=>({...p,prices:prices.filter(x=>x.product===p.id)}))});}catch(e){res.status(502).json({error:e.message});}});
app.post("/api/admin/sync",owner,csrf,async(req,res)=>{try{const [p,pr]=await Promise.all([all("products"),all("prices")]);db.prepare("INSERT INTO catalog_sync(id,synced_at,product_count,price_count) VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET synced_at=excluded.synced_at,product_count=excluded.product_count,price_count=excluded.price_count").run(new Date().toISOString(),p.length,pr.length);res.json({ok:true,products:p.length,prices:pr.length});}catch(e){res.status(502).json({error:e.message});}});
app.post("/api/admin/prices",owner,csrf,async(req,res)=>{const product=String(req.body.product||""),amount=Number(req.body.amountCents),nickname=String(req.body.nickname||"").slice(0,60);if(!/^prod_[A-Za-z0-9]+$/.test(product)||!Number.isInteger(amount)||amount<50||amount>1000000)return res.status(400).json({error:"Invalid product or price."});try{const p=await stripeApi("prices","POST",{product,currency:"usd",unit_amount:String(amount),active:"false",nickname});res.status(201).json({price:p});}catch(e){res.status(502).json({error:e.message});}});

app.use(express.static(path.join(__dirname,"public")));
app.get("*",(req,res)=>res.sendFile(path.join(__dirname,"public","index.html")));
app.listen(PORT,()=>console.log(`Redwood Grill website listening on ${PORT}`));
