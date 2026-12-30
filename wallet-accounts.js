/* Physical payment channels: separate from SafeSpend budget allocations. */
(function(){
"use strict";
const $=id=>document.getElementById(id);
const money=n=>"¥"+(Math.round((Number(n)||0)*100)/100).toLocaleString("zh-CN",{maximumFractionDigits:2});
const round=n=>Math.round((Number(n)||0)*100)/100;
const clean=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const defaults=[{id:"wallet_wechat",name:"微信",openingBalance:0},{id:"wallet_alipay",name:"支付宝",openingBalance:0},{id:"wallet_bank",name:"银行卡",openingBalance:0},{id:"wallet_cash",name:"现金",openingBalance:0}];
const accounts=()=>Array.isArray(S.paymentAccounts)?S.paymentAccounts:[];
const account=id=>accounts().find(a=>a.id===id);
const name=id=>account(id)?.name||"原支付渠道";
function effect(t,id){
  if(!id||t.shortInternalTransferId)return 0;
  if(t.type==="bank_wallet_debit")return t.walletAccountId===id?-round(t.amount):0;
  if(t.type==="wallet_transfer")return (t.toAccountId===id?round(t.amount):0)-(t.fromAccountId===id?round(t.amount):0);
  if(t.type==="wallet_adjustment")return t.walletAccountId===id?round(t.delta):0;
  // A variable earmark is already excluded from the free wallet balance.
  // Moving it to a distinct locked account must reduce gross holdings once.
  if(t.type==="project_transfer"&&t.variableToShort===true&&t.savingDestination==="short")
    return t.walletFromAccountId===id?-round(t.amount):0;
  // Locked savings accounts are a distinct physical holding. Each transfer
  // posts a matching credit/debit in the chosen liquid payment channel.
  if(t.shortAccountId&&(t.type==="short_transfer"||t.type==="pocket_to_short"||t.type==="extra_saving")){
    if(t.type==="short_transfer"&&t.direction==="out"){
      return t.walletToAccountId===id?round(t.amount):0;
    }
    return t.walletFromAccountId===id?-round(t.amount):0;
  }
  // Itemized living settlement: debit each physical channel exactly once.
  // Old settlements without the explicit split flag retain their original effect.
  if(t.type==="living_settlement"&&t.livingWalletSplit===true&&!t.autoSettled){
    return -round((Array.isArray(t.livingItems)?t.livingItems:[]).reduce((n,x)=>
      n+(x?.walletAccountId===id?Math.max(0,Math.round((Number(x.amount)||0)*100)):0),0)/100);
  }
  if(t.walletAccountId!==id)return 0;
  if(t.type==="income")return round(t.amount)-round(typeof incomeLockedSavingAmount==="function"?incomeLockedSavingAmount(t):0);
  if(t.type==="credit_loan")return round(t.amount);
  if(t.type==="aa_receive")return round(t.amount);
  if(t.type==="credit_repayment")return -round(round(t.amount)+round(t.fee));
  if(t.type==="living_batch")return -Math.max(0,round(t.amount)-round(t.batchShortPaid));
  if(t.type==="expense")return -round(t.amount);
  // Only the additional manual amount is a real payment: batch purchases
  // and ordinary daily purchases already have their own payment records.
  if(t.type==="living_settlement"&&!t.autoSettled)return -round(t.manualActualSpent===undefined?t.actualSpent:t.manualActualSpent);
  return 0;
}
// The gross ledger includes funds in dedicated variable savings held at the
// same provider. The public balance excludes them for ALL screens and checks.
function grossBalanceAt(id,asOf){
  const a=account(id);
  if(!a)return 0;
  const rows=[...(S.tx||[]),...(typeof bankWalletDebits==="function"?bankWalletDebits():[])].filter(t=>!asOf||!t.date||t.date<=asOf);
  // A verified calibration is an absolute checkpoint, not another income.
  // A same-day row appended after it remains a real subsequent movement.
  let anchor=null,anchorIndex=-1;
  rows.forEach((t,j)=>{
    if(t.type==="wallet_adjustment"&&t.walletAccountId===id&&Number.isFinite(t.walletGrossCheckpoint)&&(!anchor||String(t.date)>=String(anchor.date))){
      anchor=t;anchorIndex=j;
    }
  });
  if(anchor){
    // A calibration captures all same-day movements already entered at that
    // moment. If one is later edited or deleted, post only its net change.
    // Older dates remain absorbed by the verified checkpoint.
    const snapshot=Array.isArray(anchor.walletSameDayEffects)?anchor.walletSameDayEffects:null;
    if(!snapshot)return round(anchor.walletGrossCheckpoint+rows.reduce((n,t,j)=>
      n+((t.date>anchor.date||t.date===anchor.date&&j>anchorIndex)?effect(t,id):0),0));
    const captured=new Map(snapshot.map(x=>[x.id,round(x.amount)]));
    let movement=0;
    for(const [j,t] of rows.entries()){
      if(t.type==="wallet_adjustment"||!t.id)continue;
      if(captured.has(t.id)){
        movement+=effect(t,id)-captured.get(t.id);
        captured.delete(t.id);
      }else if(t.date>anchor.date||t.date===anchor.date&&j>anchorIndex){
        movement+=effect(t,id);
      }
    }
    // Deleting a previously captured same-day row reverses its ledger effect.
    for(const amount of captured.values())movement-=amount;
    return round(anchor.walletGrossCheckpoint+movement);
  }
  return round(round(a.openingBalance)+rows.reduce((n,t)=>n+effect(t,id),0));
}
function reservedAt(id,asOf){
  if(typeof window.projectSavingsReservedByWallet!=="function")return 0;
  return Math.max(0,round(window.projectSavingsReservedByWallet(asOf)[id]));
}
// Older builds let the Now screen subtract an earmark while calibration used
// the gross balance. Neutralize a redundant compensation only when the old
// adjustment exactly equals the separately held funds and its stated target
// agrees with the gross ledger. Keep its recorded original delta for audit.
let reconciledState=null;
function reconcileLegacyWalletAdjustments(){
  if(reconciledState===S||typeof window.projectSavingsReservedByWallet!=="function")return;
  reconciledState=S;
  const rows=(S.tx||[]);
  const explicit=rows.filter(t=>t.type==="income"&&
    [...(t.alloc?.projects||[]),...(t.alloc?.lightPlans||[])].some(x=>x.holdingVariableAccountId)
    ||t.isVariableSavingEntry).map(t=>t.date).filter(Boolean).sort();
  if(!explicit.length)return;
  let changed=false;
  const corrections=rows.filter(t=>t.type==="wallet_adjustment"&&!t.walletBalanceBasis&&
    t.date>=explicit[0]&&round(t.delta)<0&&Number.isFinite(Number(t.targetBalance)))
    .slice().sort((a,b)=>String(a.date).localeCompare(String(b.date))||String(a.id).localeCompare(String(b.id)));
  for(const t of corrections){
    const held=reservedAt(t.walletAccountId,t.date);
    if(held<=0||round(t.delta+held)!==0||
       round(grossBalanceAt(t.walletAccountId,t.date)-Number(t.targetBalance))!==0)continue;
    t.legacyGrossDelta=round(t.delta);
    t.delta=0;
    t.walletBalanceBasis="available";
    t.variableSavingCalibrationReconciled=true;
    changed=true;
  }
  if(changed)save();
}
function balanceAt(id,asOf){
  reconcileLegacyWalletAdjustments();
  return round(grossBalanceAt(id,asOf)-reservedAt(id,asOf));
}
function balance(id){return balanceAt(id,typeof td==="function"?td():"");}
function selectOptions(selected=""){
  return '<option value="">未指定渠道</option>'+accounts().map(a=>
    '<option value="'+clean(a.id)+'" '+(selected===a.id?"selected":"")+'>'+clean(a.name)+' · '+money(window.Wallets?.balance?window.Wallets.balance(a.id):balance(a.id))+'</option>').join("");
}
function selected(key){
  const id=$("wallet_"+key)?.value||"";
  if(account(id)){
    if(["income","creditLoan"].includes(key))S.settings.walletIncomeDefault=id;
    else if(["spend","bill","living","batch","creditRepay"].includes(key))S.settings.walletSpendDefault=id;
    return id;
  }
  return "";
}
function refreshSelectors(){return typeof readView==="function"?readView(refreshSelectorsRead):refreshSelectorsRead();}
function refreshSelectorsRead(){
  // All payment selectors show the same account list and same dated balance.
  // Generate it once per refresh and keep the native controls in place when
  // the choices have not changed.
  const markup=selectOptions();
  ["income","spend","living","batch","bill","creditLoan","creditRepay","from","to"].forEach(key=>{
    const el=$("wallet_"+key);
    if(!el)return;
    const old=el.value;
    if(el.dataset.walletOptionsMarkup!==markup){
      el.innerHTML=markup;
      el.dataset.walletOptionsMarkup=markup;
    }
    let next="";
    if(account(old))next=old;
    else if(["income","creditLoan"].includes(key))next=account(S.settings.walletIncomeDefault)?S.settings.walletIncomeDefault:"";
    else if(["spend","living","batch","bill","creditRepay"].includes(key))next=account(S.settings.walletSpendDefault)?S.settings.walletSpendDefault:"";
    if(el.value!==next)el.value=next;
  });
}
const field=(id,label)=>'<div class="walletField"><label for="wallet_'+id+'">'+label+'</label><select id="wallet_'+id+'"></select></div>';
function mount(){
  const style=document.createElement("style");
  style.textContent=[
    '.walletList{display:grid;gap:2px}',
    '.walletAccountRow{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:11px 2px;border-bottom:1px solid var(--line);cursor:pointer}',
    '.walletAccountRow:last-child{border-bottom:0}',
    '.walletAccountRow strong{font-size:15px;font-variant-numeric:tabular-nums}',
    '.walletAccountRow .walletAccountArrow{margin-left:6px;color:var(--muted);font-size:13px}',
    '.walletPlanActions{display:flex;gap:8px;margin-top:11px}',
    '.walletPlanActions button{flex:1}',
    '.walletNegative{color:var(--danger)!important}',
    '.walletSummary{font-weight:750;font-variant-numeric:tabular-nums;white-space:nowrap}',
    '.walletField select{width:100%}',
    '.walletNowHead{display:flex;align-items:center;gap:10px;margin-bottom:9px}',
    '.walletNowHead .name{flex:1}',
    '.walletNowGrid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}',
    '.walletNowCell{min-width:0;padding:10px 12px;border:1px solid var(--line);border-radius:12px;background:var(--card,#fff)}',
    '.walletNowCell .meta{font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.walletNowCell strong{display:block;margin-top:4px;font-size:15px;font-weight:750;font-variant-numeric:tabular-nums}',
    '.walletNowCell .walletNowSaving{margin-top:5px;font-size:10px;font-weight:650;line-height:1.35;color:var(--muted);font-variant-numeric:tabular-nums;cursor:pointer;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;touch-action:pan-y}',
    '.walletNowSaving:focus-visible{outline:1px solid var(--accent);outline-offset:3px;border-radius:3px}',
    '.walletReleaseAmount{display:flex;gap:8px;align-items:center}.walletReleaseAmount input{flex:1;min-width:0}.walletReleaseAmount button{flex:none;white-space:nowrap}',
    '.walletNowSection .sectionHeader{display:flex;align-items:center;justify-content:space-between;gap:9px}',
    '.walletNowSection .sectionHeader .sectionTitle{min-width:0}',
    '.walletNowSection .walletNowHeaderActions{display:flex;align-items:center;gap:6px;flex-shrink:0}',
    '.walletNowSection .sectionHeader button{padding:7px 10px;font-size:11px}',
    '.walletNowSection .walletNote{font-size:11px;color:var(--muted);margin-top:8px}'
  ].join("");
  document.head.appendChild(style);
  // Keep account setup together with other planning rules.
  const planSection=document.createElement("div");
  planSection.className="section walletPlanSection";
  planSection.innerHTML=
    '<div class="sectionTitle">支付渠道管理</div><div class="card">'+
    '<div class="name">账户设置与余额校准</div>'+

    '<div class="walletList" id="walletAccountList" style="margin-top:9px"></div>'+
    '<div class="walletPlanActions"><button class="secondary" id="walletAddBtn" type="button">添加支付渠道</button></div>'+

    '</div>';
  // Keep earlier Plan sections' collapse-state keys unchanged.
  $("plan")?.appendChild(planSection);
  // Now focuses on the current balances and an immediate transfer action.
  $("now")?.querySelector(".grid")?.insertAdjacentHTML("afterend",
    '<div class="section walletNowSection" id="walletNowSection">'+
    '<div class="sectionHeader"><div class="sectionTitle">支付渠道余额</div>'+
    '<div class="walletNowHeaderActions">'+
    '<button class="sectionToggle" id="walletTransferBtn" type="button">渠道互转</button>'+
    '<button class="sectionToggle" id="walletNowToggle" type="button" aria-controls="walletNowBody" aria-expanded="true">收起</button></div></div>'+
    '<div class="sectionBody" id="walletNowBody">'+
    '<div class="card"><div class="walletNowHead"><span class="name">当前可用渠道合计</span>'+
    '<strong id="walletTotal" class="walletSummary">¥0</strong></div>'+
    '<div class="walletNowGrid" id="walletNowList"></div>'+
    '</div></div></div>');
  $("incSaving")?.closest("div")?.insertAdjacentHTML("afterend",field("income","到账渠道"));
  $("spendAmount")?.closest("div")?.insertAdjacentHTML("afterend",field("spend","实际付款渠道"));
  $("livingActualSpent")?.closest("div")?.insertAdjacentHTML("afterend",field("living","额外基础生活的付款渠道"));
  $("livingBatchAmount")?.closest("div")?.insertAdjacentHTML("afterend",field("batch","实际付款渠道"));
  const markup=[
    '<div class="sheet" id="walletTransferSheet"><div class="sheetCard"><div class="sheetTitle">渠道之间转账</div><div class="formGrid one">',
    field("from","转出账户"),field("to","转入账户"),
    '<div><label>转账金额</label><input id="wallet_transferAmount" type="number" inputmode="decimal" step="0.01" min="0.01"></div>',
    '<div class="meta" id="wallet_transferFundingHint"></div>',
    '<div><label>日期</label><input id="wallet_transferDate" type="date"></div>',
    '<div><label>备注</label><input id="wallet_transferNote" placeholder="例如 微信转支付宝"></div>',
    '</div>',
    '<div class="actions"><button class="ghost" type="button" id="wallet_transferCancel">取消</button><button class="primary" type="button" id="wallet_transferSave">确认转账</button></div></div></div>',
    '<div class="sheet" id="walletReleaseSheet"><div class="sheetCard"><div class="sheetTitle">普通储蓄转入零花钱</div>'+
    '<div class="formGrid one"><div class="meta" id="wallet_releaseChannel"></div>'+
    '<div><label for="wallet_releaseAmount">转入金额</label><div class="walletReleaseAmount"><input id="wallet_releaseAmount" type="number" inputmode="decimal" step="0.01" min="0.01"><button class="ghost" type="button" id="wallet_releaseAll">全部</button></div></div>'+
    '<div class="meta" id="wallet_releasePreview" aria-live="polite"></div></div>'+
    '<div class="actions"><button class="ghost" type="button" id="wallet_releaseCancel">取消</button><button class="primary" type="button" id="wallet_releaseSave">确认转入</button></div></div></div>',
    '<div class="sheet" id="walletAccountSheet"><div class="sheetCard"><div class="sheetTitle" id="walletAccountTitle">支付渠道</div>',
    '<input id="wallet_accountId" type="hidden"><div class="formGrid one">',
    '<div><label>渠道名称</label><input id="wallet_accountName" maxlength="36" placeholder="例如 招商银行储蓄卡"></div>',
    '<div><label id="wallet_accountBalanceLabel">当前实际余额</label><input id="wallet_accountBalance" type="number" inputmode="decimal" step="0.01"></div>',
    '<div><label>备注</label><input id="wallet_accountNote" maxlength="80" placeholder="余额校准说明，可选"></div>',
    '</div>',
    '<div class="actions"><button class="ghost" type="button" id="wallet_accountCancel">取消</button><button class="primary" type="button" id="wallet_accountSave">保存</button></div>',
    '<button class="danger" type="button" id="wallet_accountDelete" style="display:none;width:100%;margin-top:9px">删除渠道</button></div></div>',
    '<div class="sheet" id="walletBillSheet"><div class="sheetCard"><div class="sheetTitle" id="wallet_billTitle">确认账单付款</div><div class="formGrid one">',
    field("bill","实际付款渠道"),
    '</div>',
    '<div class="actions"><button class="ghost" type="button" id="wallet_billCancel">取消</button><button class="primary" type="button" id="wallet_billSave">确认已支付</button></div></div></div>'
  ].join("");
  document.body.insertAdjacentHTML("beforeend",markup);
  $("walletAddBtn").onclick=()=>openAccount("");
  $("walletTransferBtn").onclick=openTransfer;
  initWalletNowFold();
  initWalletRelease();
  $("wallet_accountCancel").onclick=()=>closeSheet("walletAccountSheet");
  $("wallet_transferCancel").onclick=()=>{transferOpenToken++;closeSheet("walletTransferSheet");};
  $("wallet_billCancel").onclick=()=>closeSheet("walletBillSheet");
  $("walletAccountList").addEventListener("click",e=>{
    const row=e.target.closest("[data-wallet-id]");
    if(row)openAccount(row.dataset.walletId);
  });
  $("walletAccountList").addEventListener("keydown",e=>{
    if(e.key!=="Enter"&&e.key!==" ")return;
    const row=e.target.closest("[data-wallet-id]");
    if(!row)return;
    e.preventDefault();
    openAccount(row.dataset.walletId);
  });
  $("wallet_accountSave").onclick=saveAccount;
  $("wallet_accountDelete").onclick=deleteAccount;
  $("wallet_transferSave").onclick=saveTransfer;
  $("wallet_from").addEventListener("change",refreshTransferFunding);
  $("wallet_billSave").onclick=()=>{
    const d=$("walletBillSheet").dataset,id=selected("bill");
    closeSheet("walletBillSheet");
    markBillHandled(d.billId,d.dueDate,id);
  };
}
const WALLET_FOLD_STORAGE="safespend_section_ui_v1";
const WALLET_FOLD_KEY="now:walletBalancesCollapsed";
function setWalletNowCollapsed(collapsed){
  const section=$("walletNowSection"),body=$("walletNowBody"),button=$("walletNowToggle");
  if(!section||!body||!button)return;
  section.classList.toggle("collapsed",collapsed);
  body.hidden=collapsed;
  button.textContent=collapsed?"展开":"收起";
  button.setAttribute("aria-expanded",String(!collapsed));
}
function initWalletNowFold(){
  let collapsed=false;
  try{
    const state=JSON.parse(localStorage.getItem(WALLET_FOLD_STORAGE)||"{}");
    collapsed=!!(state&&state[WALLET_FOLD_KEY]);
  }catch(e){}
  setWalletNowCollapsed(collapsed);
  $("walletNowToggle").addEventListener("click",()=>{
    const next=!$("walletNowSection").classList.contains("collapsed");
    setWalletNowCollapsed(next);
    try{
      const state=JSON.parse(localStorage.getItem(WALLET_FOLD_STORAGE)||"{}")||{};
      state[WALLET_FOLD_KEY]=next;
      localStorage.setItem(WALLET_FOLD_STORAGE,JSON.stringify(state));
    }catch(e){}
  });
}
function render(){
  if(!$("walletAccountList"))return;
  const list=accounts().filter(a=>!a.isProjectSubaccount).map(a=>({id:a.id,name:a.name,amount:window.Wallets.balance(a.id)}));
  // Now and Plan share the same canonical available balance.
  const availableList=list.map(a=>({...a,available:a.amount}));
  const visibleBalances=new Map(list.map(a=>[a.id,a.amount]));
  rememberTransferSnapshot(accounts().map(a=>({id:a.id,name:a.name,
    amount:visibleBalances.has(a.id)?visibleBalances.get(a.id):window.Wallets.balance(a.id)})));
  // Read the reconciled ordinary-savings allocation used by the Savings page,
  // not the raw stored distribution. Zero and unallocated portions stay hidden.
  const ordinaryShares=typeof window.ordinaryWalletShares==="function"?window.ordinaryWalletShares():{};
  $("walletTotal").textContent=money(availableList.reduce((sum,a)=>sum+a.available,0));
  $("walletNowList").innerHTML=availableList.length?availableList.map(a=>{
    const ordinaryCents=Math.max(0,Math.round((Number(ordinaryShares[a.id])||0)*100));
    const ordinaryNote=ordinaryCents>0
      ?'<div class="walletNowSaving" data-release-wallet="'+clean(a.id)+'" role="button" tabindex="0" aria-label="长按将'+clean(a.name)+'普通储蓄转入零花钱">其中普通储蓄 '+money(ordinaryCents/100)+'</div>':"";
    return '<div class="walletNowCell"><div class="meta">'+clean(a.name)+'</div>'+
      '<strong class="'+(a.available<0?"walletNegative":"")+'">'+money(a.available)+'</strong>'+
      ordinaryNote+'</div>';
  }).join(""):'<div class="note" style="grid-column:1/-1">前往“计划”添加支付渠道。</div>';
  $("walletAccountList").innerHTML=list.map(a=>
    '<div class="walletAccountRow" data-wallet-id="'+clean(a.id)+'" role="button" tabindex="0">'+
    '<div><div class="name">'+clean(a.name)+'</div>'+
    '<div class="meta">管理账户与校准余额</div></div>'+
    '<div style="display:flex;align-items:center"><strong class="'+(a.amount<0?"walletNegative":"")+'">'+money(a.amount)+'</strong>'+
    '<span class="walletAccountArrow">›</span></div></div>'
  ).join("");
  refreshSelectors();
}
let releaseWalletId="",releaseMax=0,releasePocket=0;
function releasePreview(){
  const input=$("wallet_releaseAmount"),raw=Number(input.value);
  const value=round(raw),valid=input.value.trim()!==""&&Number.isFinite(raw)&&value>0&&value<=releaseMax;
  $("wallet_releaseSave").disabled=!valid;
  $("wallet_releasePreview").textContent=valid
    ?"普通储蓄剩余 "+money(releaseMax-value)+" · 零花钱 "+money(releasePocket)+" → "+money(releasePocket+value)
    :"请输入不超过 "+money(releaseMax)+" 的金额";
}
function openWalletRelease(id){
  const get=()=>({max:Math.max(0,round(window.ordinaryWalletShares?.()[id])),pocket:bal().safe});
  const snapshot=typeof readView==="function"?readView(get):get();
  if(!account(id)||snapshot.max<=0)return msg("该渠道没有可转入的普通储蓄");
  releaseWalletId=id;releaseMax=snapshot.max;releasePocket=snapshot.pocket;
  $("wallet_releaseChannel").textContent=name(id)+" · 可转入 "+money(releaseMax);
  $("wallet_releaseAmount").max=releaseMax.toFixed(2);
  $("wallet_releaseAmount").value=releaseMax.toFixed(2);
  releasePreview();
  $("walletReleaseSheet").classList.add("show");
}
function initWalletRelease(){
  const list=$("walletNowList");
  let timer=null,x=0,y=0,pointer=null;
  const cancel=()=>{if(timer!==null)clearTimeout(timer);timer=null;pointer=null;};
  list.addEventListener("pointerdown",e=>{
    if(e.isPrimary===false||(e.pointerType==="mouse"&&e.button!==0))return;
    const target=e.target.closest("[data-release-wallet]");
    if(!target)return;
    cancel();x=e.clientX;y=e.clientY;pointer=e.pointerId;
    timer=setTimeout(()=>{
      cancel();if(target.isConnected)openWalletRelease(target.dataset.releaseWallet);
    },520);
  });
  list.addEventListener("pointermove",e=>{
    if(e.pointerId===pointer&&(Math.abs(e.clientX-x)>9||Math.abs(e.clientY-y)>9))cancel();
  });
  ["pointerup","pointercancel","pointerleave"].forEach(type=>list.addEventListener(type,cancel));
  list.addEventListener("contextmenu",e=>{if(e.target.closest("[data-release-wallet]"))e.preventDefault();});
  list.addEventListener("keydown",e=>{
    const target=e.target.closest("[data-release-wallet]");
    if(target&&(e.key==="Enter"||e.key===" ")){e.preventDefault();openWalletRelease(target.dataset.releaseWallet);}
  });
  $("wallet_releaseAmount").addEventListener("input",releasePreview);
  $("wallet_releaseAll").onclick=()=>{$("wallet_releaseAmount").value=releaseMax.toFixed(2);releasePreview();};
  $("wallet_releaseCancel").onclick=()=>closeSheet("walletReleaseSheet");
  $("wallet_releaseSave").onclick=()=>{
    const input=$("wallet_releaseAmount"),value=Number(input.value);
    if(!input.value.trim()||!Number.isFinite(value)||round(value)<=0||round(value)>releaseMax)return;
    $("wallet_releaseSave").disabled=true;
    if(window.releaseOrdinaryWalletToPocket?.(releaseWalletId,value)){
      closeSheet("walletReleaseSheet");renderAll();msg("已转入零花钱 "+money(value));
    }else releasePreview();
  };
}
function openAccount(id){return typeof readView==="function"?readView(()=>openAccountRead(id)):openAccountRead(id);}
function openAccountRead(id){
  const a=account(id);
  $("wallet_accountId").value=a?.id||"";
  $("wallet_accountName").value=a?.name||"";
  $("wallet_accountBalance").value=a?balance(a.id):0;
  $("wallet_accountNote").value="";
  $("wallet_accountBalanceLabel").textContent=a?"当前实际余额（校准）":"初始实际余额";
  $("walletAccountTitle").textContent=a?"支付渠道 · "+a.name:"添加支付渠道";
  $("wallet_accountDelete").style.display=a?"block":"none";
  $("walletAccountSheet").classList.add("show");
}
function saveAccount(){
  const id=$("wallet_accountId").value,title=$("wallet_accountName").value.trim(),raw=$("wallet_accountBalance").value;
  const target=round(Number(raw));
  if(!title||!raw||!Number.isFinite(Number(raw)))return msg("请输入名称及有效余额");
  const normalized=v=>String(v||"").replace(/[\s·•._—–-]+/g,"").toLowerCase();
  if((S.projects||[]).some(p=>p.name&&normalized(title).includes(normalized(p.name)))
    &&accounts().some(a=>a.id!==id&&normalized(title).startsWith(normalized(a.name))
      &&normalized(title)!==normalized(a.name)))
    return msg("专项资金名称请在收入分配的存放位置中填写，支付渠道只需建立实际账户");
  if(id){
    const a=account(id);if(!a)return msg("渠道已不存在");
    const delta=round(target-balance(id));
    a.name=title;
    S.tx.push({id:"wa"+Date.now(),date:td(),type:"wallet_adjustment",
      walletAccountId:id,delta,targetBalance:target,walletBalanceBasis:"available",walletGrossCheckpoint:round(target+reservedAt(id,td())),
      walletSameDayEffects:[...(S.tx||[]),...(typeof bankWalletDebits==="function"?bankWalletDebits():[])].filter(t=>t.id&&t.date===td()&&t.type!=="wallet_adjustment")
        .map(t=>({id:t.id,amount:effect(t,id)})),note:$("wallet_accountNote").value.trim()});
  }else S.paymentAccounts.push({id:"wallet_"+Date.now(),name:title,openingBalance:target});
  save();closeSheet("walletAccountSheet");scheduleRender();msg("渠道余额已更新");
}
function deleteAccount(){
  const id=$("wallet_accountId").value,a=account(id);if(!a)return;
  if(!pocketOnlyAt()&&Math.max(0,Number(S.settings?.ordinaryWalletShares?.[id])||0)>.005)
    return msg("请先在储蓄明细中将此渠道的普通储蓄分布调整为零");
  if(S.tx.some(t=>t.walletAccountId===id||t.fromAccountId===id||t.toAccountId===id|| (t.livingWalletSplit===true&&Array.isArray(t.livingItems)&&t.livingItems.some(x=>x.walletAccountId===id))))
    return msg("此渠道已有流水，请先变更关联流水");
  if(!confirm("删除支付渠道「"+a.name+"」？"))return;
  S.paymentAccounts=S.paymentAccounts.filter(x=>x.id!==id);
  save();closeSheet("walletAccountSheet");scheduleRender();msg("渠道已删除");
}
// Reuse the current Now-panel ledger snapshot; never re-run the project
// accounting engine for a transfer form's input or account selection.
let transferSnapshot=null,transferOpenToken=0,transferSaving=false;
function rememberTransferSnapshot(rows){
  transferSnapshot={state:S,tx:S.tx,count:S.tx.length,revision:ledgerRevision,date:td(),rows,
    byId:new Map(rows.map(a=>[a.id,a.amount]))};
  return transferSnapshot;
}
function transferSnapshotIsCurrent(snapshot=transferSnapshot){
  return !!snapshot&&snapshot.state===S&&snapshot.tx===S.tx&&snapshot.count===S.tx.length
    &&snapshot.revision===ledgerRevision&&snapshot.date===td();
}
function refreshTransferFunding(){
  const id=$("wallet_from").value;
  const balance=transferSnapshotIsCurrent()?transferSnapshot.byId.get(id):undefined;
  $("wallet_transferFundingHint").textContent=balance===undefined?"":"该渠道余额 "+money(balance);
}
function setTransferSelectors(rows){
  const markup='<option value="">未指定渠道</option>'+rows.map(a=>
    '<option value="'+clean(a.id)+'">'+clean(a.name)+(a.amount===undefined?"":" · "+money(a.amount))+'</option>').join("");
  ["from","to"].forEach(key=>{
    const el=$("wallet_"+key),previous=el.value;
    if(el.dataset.walletOptionsMarkup!==markup){
      el.innerHTML=markup;
      el.dataset.walletOptionsMarkup=markup;
    }
    if(account(previous)&&el.value!==previous)el.value=previous;
  });
}
// Yield a paint even on a cold/stale snapshot; the form itself is usable
// immediately. The actual save always checks fresh ledger balances.
function afterTransferPaint(work){
  let fired=false;
  const run=()=>{if(fired)return;fired=true;work();};
  requestAnimationFrame(()=>setTimeout(run,0));
  setTimeout(run,100);
}
function openTransfer(){
  if(transferSaving)return;
  const sheet=$("walletTransferSheet"),token=++transferOpenToken;
  const ready=transferSnapshotIsCurrent();
  const rows=ready?transferSnapshot.rows:accounts().map(a=>({id:a.id,name:a.name}));
  setTransferSelectors(rows);
  $("wallet_from").value=rows[0]?.id||"";
  $("wallet_to").value=rows[1]?.id||"";
  const date=td();
  $("wallet_transferDate").value=date;
  $("wallet_transferDate").max=date;
  $("wallet_transferAmount").value="";
  $("wallet_transferNote").value="";
  $("wallet_transferSave").disabled=false;
  $("wallet_transferSave").textContent="确认转账";
  refreshTransferFunding();
  sheet.classList.add("show");
  if(typeof syncDateDisplays==="function")syncDateDisplays(sheet);
  if(!ready)afterTransferPaint(()=>{
    if(token!==transferOpenToken||!sheet.classList.contains("show")||transferSaving)return;
    try{
      const snapshot=readView(()=>rememberTransferSnapshot(accounts().map(a=>({
        id:a.id,name:a.name,amount:window.Wallets.balance(a.id)}))));
      setTransferSelectors(snapshot.rows);
      refreshTransferFunding();
    }catch(error){msg("余额预览暂不可用，保存时将重新校验");}
  });
}
function transferValidationDates(date,today,rows){
  return [...new Set([date,today,...rows.map(t=>t.date).filter(d=>d&&d>=date)])].sort();
}
function commitWalletTransfer(draft){
  const {from,to,date,amount,note}=draft,today=td();
  const previous=S.tx;
  const dates=transferValidationDates(date,today,previous);
  // Ordinary daily transfers do not touch budget allocations or project holdings.
  // For a transfer appended today with no future rows, its source debit is
  // exactly the amount; same-day checkpoints also include subsequent rows.
  const direct=date===today&&dates.length===1;
  const before=readView(()=>{
    const current=window.Wallets.balanceAt(from,today);
    if(amount>Math.max(0,current)+.005)return {error:"该渠道可用资金不足"};
    if(direct)return {current,balances:[current]};
    const balances=dates.map(d=>window.Wallets.balanceAt(from,d));
    if(amount>balances[0]+.005)return {error:"转账日期的账户余额不足"};
    return {current,balances};
  });
  if(before.error)return before.error;
  const entry={id:"wt"+Date.now()+"_"+Math.random().toString(36).slice(2,6),
    type:"wallet_transfer",date,fromAccountId:from,toAccountId:to,amount,ordinaryAmount:0,note};
  S.tx=[...previous,entry];
  invalidateCalculationScope();
  try{
    // Backdated/future-sensitive entries must still pass every affected date.
    if(!direct&&!readView(()=>dates.every((d,i)=>
      window.Wallets.balanceAt(from,d)>=Math.min(0,before.balances[i])-.005))){
      S.tx=previous;invalidateCalculationScope();
      return "这笔转账会造成后续账户余额不足，请检查日期";
    }
    save();
  }catch(error){
    S.tx=previous;invalidateCalculationScope();throw error;
  }
  return "";
}
function saveTransfer(){
  if(transferSaving)return;
  const from=$("wallet_from").value,to=$("wallet_to").value,date=$("wallet_transferDate").value||td();
  const raw=$("wallet_transferAmount").value,amount=round(Number(raw));
  if(!account(from)||!account(to)||from===to)return msg("请选择两个不同渠道");
  if(!raw.trim()||!Number.isFinite(Number(raw))||amount<=0)return msg("请输入有效的转账金额");
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||date>td())return msg("请选择有效的转账日期");
  const draft={from,to,date,amount,note:$("wallet_transferNote").value.trim()};
  const button=$("wallet_transferSave"),cancel=$("wallet_transferCancel"),token=transferOpenToken;
  transferSaving=true;button.disabled=true;cancel.disabled=true;button.textContent="校验中…";
  afterTransferPaint(()=>{
    try{
      if(token!==transferOpenToken||!$("walletTransferSheet").classList.contains("show"))return;
      const error=commitWalletTransfer(draft);
      if(error)return msg(error);
      transferOpenToken++;
      closeSheet("walletTransferSheet");
      scheduleRender();
      msg("两个渠道余额已同步");
    }catch(error){msg("转账未保存，请检查账目或存储空间后重试");}
    finally{
      transferSaving=false;button.disabled=false;cancel.disabled=false;button.textContent="确认转账";
    }
  });
}
function openBillPayment(billId,dueDate){return typeof readView==="function"?readView(()=>openBillPaymentRead(billId,dueDate)):openBillPaymentRead(billId,dueDate);}
function openBillPaymentRead(billId,dueDate){
  const b=S.bills.find(x=>x.id===billId);if(!b)return;
  $("walletBillSheet").dataset.billId=billId;
  $("walletBillSheet").dataset.dueDate=dueDate;
  $("wallet_billTitle").textContent="支付账单 · "+b.name+" · "+money(billCycleRemainingAmount(b,dueDate));
  refreshSelectors();$("walletBillSheet").classList.add("show");
}
function injectEditor(t){
  if(!["income","expense","living_batch","living_settlement"].includes(t.type))return;
  const box=$("editTxFields")?.querySelector(".formGrid");if(!box)return;
  const div=document.createElement("div");
  div.className="walletField";
  div.innerHTML='<label for="wallet_edit">实际'+(t.type==="income"?"到账":"付款")+'渠道</label><select id="wallet_edit">'+selectOptions(t.walletAccountId||"")+'</select>';
  box.appendChild(div);
}
function editSelected(t){
  const id=$("wallet_edit")?.value||"";
  t.walletAccountId=account(id)?id:"";
}
function inlineTag(t){
  if(t?.walletAccountId&&account(t.walletAccountId))return " · "+clean(name(t.walletAccountId));
  if(t?.type==="expense"&&t.bucket==="project")return " · 实际付款渠道待核对";
  return "";
}
function txHtml(t){
  if(t.type==="wallet_transfer")return '<div class="item"><div class="txRow"><div class="txLeft"><div class="name">支付渠道互转 · '+clean(name(t.fromAccountId))+' → '+clean(name(t.toAccountId))+
    '</div><div class="meta">'+clean(t.date)+(round(t.ordinaryAmount)>0?" · 其中普通储蓄 "+money(t.ordinaryAmount):"")+
    (t.note?" · "+clean(t.note):"")+'</div></div><div class="txRight"><div class="txAmount txMuted">'+money(t.amount)+'</div></div></div></div>';
  if(t.type==="wallet_adjustment")return '<div class="item"><div class="txRow"><div class="txLeft"><div class="name">支付渠道余额校准 · '+clean(name(t.walletAccountId))+
    '</div><div class="meta">'+clean(t.date)+' · 校准后 '+money(t.targetBalance)+(t.note?" · "+clean(t.note):"")+'</div></div><div class="txRight"><div class="txAmount txMuted">'+(t.delta>=0?"+":"−")+money(Math.abs(t.delta))+'</div></div></div></div>';
  return "";
}
function renderAll(){if(typeof scheduleRender==="function")scheduleRender();else if(typeof window.render==="function")window.render();else render();}
mount();
window.Wallets={defaults,account,balance,balanceAt,selected,selectOptions,field,refreshSelectors,render,injectEditor,editSelected,inlineTag,txHtml,openBillPayment};
})();
