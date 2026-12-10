let csrfToken="";
let selectedAmount=2500;
const $=s=>document.querySelector(s);
const money=c=>"$"+(c/100).toFixed(2);
async function api(url,opts={}){
 const headers={...(opts.headers||{})};
 if(opts.body && !(opts.body instanceof FormData))headers["Content-Type"]="application/json";
 if(opts.method&&opts.method!=="GET"){if(!csrfToken)await getCsrf();headers["X-CSRF-Token"]=csrfToken;}
 const r=await fetch(url,{...opts,headers,credentials:"same-origin"});
 const data=await r.json().catch(()=>({error:"The server returned an invalid response. Please try again."}));
 if(!r.ok)throw new Error(data.error||"Something went wrong.");
 if(data.csrfToken)csrfToken=data.csrfToken;
 return data;
}
async function getCsrf(){const r=await fetch("/api/csrf",{credentials:"same-origin"});const d=await r.json().catch(()=>({}));if(!r.ok||!d.token)throw new Error(d.error||"Could not start a secure session. Please refresh.");csrfToken=d.token;}
function toast(msg){const t=$("#toast");t.textContent=msg;t.classList.add("show");setTimeout(()=>t.classList.remove("show"),3500);}
let allMenu=[],activeCategory="All";
function renderMenu(){
 const cats=["All",...new Set(allMenu.map(x=>x.category))];
 $("#filters").innerHTML=cats.map(c=>`<button class="filter ${c===activeCategory?"active":""}" data-cat="${escapeHtml(c)}">${escapeHtml(c)}</button>`).join("");
 const items=allMenu.filter(x=>activeCategory==="All"||x.category===activeCategory);
 $("#menuGrid").innerHTML=items.map(x=>`<article class="menu-card"><span class="category">${escapeHtml(x.category)}</span><h3>${escapeHtml(x.name)}</h3><p>${escapeHtml(x.description)}</p><div class="price-list">${x.prices.map(p=>`<span class="price-tag">${escapeHtml(p.label)}<b>${money(p.amount)}</b></span>`).join("")}</div><span class="unavailable">NOT AVAILABLE YET · NO ONLINE ORDERS</span></article>`).join("");
 $("#filters").querySelectorAll("button").forEach(b=>b.addEventListener("click",()=>{activeCategory=b.dataset.cat;renderMenu();}));
}
function escapeHtml(s){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
async function loadMenu(){try{allMenu=(await api("/api/menu")).items;renderMenu();}catch{$("#menuGrid").innerHTML='<p class="empty">The menu is temporarily unavailable.</p>';}}
async function loadFundraiser(){try{const s=await api("/api/fundraiser/summary");$("#raisedSummary").textContent=`${s.contributions} confirmed contribution(s) · ${money(s.raised_cents)} raised`; }catch{$("#raisedSummary").textContent="Contribution totals will appear here.";}}
function openModal(tab="login"){$("#accountModal").classList.add("open");$("#accountModal").setAttribute("aria-hidden","false");switchTab(tab);}
function closeModal(){$("#accountModal").classList.remove("open");$("#accountModal").setAttribute("aria-hidden","true");}
function switchTab(tab){document.querySelectorAll(".tab").forEach(x=>x.classList.toggle("active",x.dataset.tab===tab));$("#loginPane").hidden=tab!=="login";$("#registerPane").hidden=tab!=="register";$("#accountMessage").textContent="";}
async function showUser(){
 try{const s=await api("/api/status");if(s.user){$("#accountBtn").textContent=s.user.role==="owner"?"Owner Dashboard":"My Account";$("#accountBtn").onclick=()=>s.user.role==="owner"?location.href="/admin":toast(`Signed in as ${s.user.username}`);}}catch{}
}
document.querySelectorAll("#accountBtn,#footerAccount").forEach(b=>b.addEventListener("click",()=>openModal()));
$("#closeModal").addEventListener("click",closeModal);
$("#accountModal").addEventListener("click",e=>{if(e.target.id==="accountModal")closeModal();});
document.querySelectorAll(".tab").forEach(b=>b.addEventListener("click",()=>switchTab(b.dataset.tab)));
async function formSubmit(form,endpoint){
 const obj=Object.fromEntries(new FormData(form).entries());
 try{const r=await api(endpoint,{method:"POST",body:JSON.stringify(obj)});closeModal();toast(`Welcome, ${r.user.username}!`);await showUser();if(r.user.role==="owner")location.href="/admin";}
 catch(e){$("#accountMessage").textContent=e.message;}
}
$("#loginForm").addEventListener("submit",e=>{e.preventDefault();formSubmit(e.target,"/api/login");});
$("#registerForm").addEventListener("submit",e=>{e.preventDefault();formSubmit(e.target,"/api/register");});
document.querySelectorAll("[data-amount]").forEach(b=>b.addEventListener("click",()=>{selectedAmount=Number(b.dataset.amount);$("#customAmount").value="";document.querySelectorAll("[data-amount]").forEach(x=>x.classList.toggle("selected",x===b));}));
$("#customAmount").addEventListener("input",()=>document.querySelectorAll("[data-amount]").forEach(x=>x.classList.remove("selected")));
$("#contributeBtn").addEventListener("click",async()=>{
 const raw=$("#customAmount").value.trim();
 const amount=raw?Math.round(Number(raw)*100):selectedAmount;
 if(!Number.isFinite(amount)||amount<500||amount>500000){toast("Choose an amount between $5 and $5,000.");return;}
 const btn=$("#contributeBtn");btn.disabled=true;btn.textContent="Connecting to Stripe…";
 try{const r=await api("/api/fundraiser/checkout",{method:"POST",body:JSON.stringify({amountCents:amount})});location.href=r.url;}
 catch(e){toast(e.message);}
 finally{btn.disabled=false;btn.innerHTML='Contribute securely <span>↗</span>';}
});
$("#hamb").addEventListener("click",()=>$(".header").classList.toggle("nav-open"));
$("#year").textContent=new Date().getFullYear();
(async()=>{await getCsrf();await loadMenu();await loadFundraiser();await showUser();const p=new URLSearchParams(location.search);if(p.get("fundraiser")==="success")toast("Thank you. Your contribution will be counted after Stripe confirms payment.");if(p.get("fundraiser")==="cancelled")toast("Checkout was cancelled. No contribution was made.");})();
