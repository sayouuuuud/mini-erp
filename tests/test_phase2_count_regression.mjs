// Independent count regression tests, run from the project root.
import test from 'node:test'
import assert from 'node:assert/strict'
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
const {runIndependentFinancialAudit:audit}=await import(pathToFileURL(resolve('src/services/financial/financialAuditEngine.ts')))
const date='2026-12-18'
const at=h=>date+'T'+h+':00:00Z'
const options={periodStart:date,periodEnd:date,now:new Date(at(16))}
const count=(egp,usd)=>({id:'count',date,closedAt:at(15),closingSource:'counted_physical',countedCashEGP:egp,countedCashUSD:usd})
const deposit={id:'x',type:'cash_in',currency:'EGP',amount:1000,createdAt:at('09')}
const base={vaultInitialBalance:0,tickets:[],dealerTickets:[],customers:[],dealers:[],wallets:[],dealerWallets:[],safeTransactions:[],storeWalletTransactions:[],dealerWalletTransactions:[],unifiedLedger:[],dealerUnifiedLedger:[],balanceWithdrawals:[],expenses:[],settlements:[],dailyClosures:[],documentedUsdRate:null}
const diff=(r,cur)=>r.currencyReconciliations.find(x=>x.currency===cur)?.difference
test('Physical EGP surplus with zero book activity',()=>{
  const r=audit({...base,dailyClosures:[count(15,0)]},options)
  assert.equal(diff(r,'EGP'),15)
})
test('Counted USD must not disappear when only EGP has ledger activity',()=>{
  const r=audit({...base,safeTransactions:[deposit],dailyClosures:[count(1000,10)]},options)
  assert.equal(diff(r,'EGP'),0)
  assert.equal(diff(r,'USD'),10)
})
test('Keep physical shortage visible on reopening the same day later',()=>{
  const wallet={id:'op',type:'operating',currency:'EGP',balance:20}
  const s={...base,safeTransactions:[deposit],dailyClosures:[count(900,0)],wallets:[wallet],
    storeWalletTransactions:[{id:'m',type:'deposit',amount:20,walletId:'op',currency:'EGP',createdAt:at(10)}],
    settlements:[{id:'s',shiftNumber:'demo',closedAt:at(14),status:'closed',auditSnapshot:{capturedAt:at(14),mainBalanceAfter:1000,walletsAfter:[wallet]}}]}
  const sameDay=audit(structuredClone(s),options)
  const later=audit(structuredClone(s),{...options,now:new Date('2026-12-19T16:00:00Z')})
  assert.equal(diff(sameDay,'EGP'),-100)
  assert.equal(diff(later,'EGP'),-100)
})
test('A later wallet movement makes the historical snapshot unverifiable',()=>{
  const wallet={id:'op',type:'operating',currency:'EGP',balance:21}
  const s={...base,safeTransactions:[deposit],dailyClosures:[count(900,0)],wallets:[wallet],storeWalletTransactions:[{id:'m',type:'deposit',amount:20,walletId:'op',currency:'EGP',createdAt:at(10)},{id:'later',type:'deposit',amount:1,walletId:'op',currency:'EGP',createdAt:at(16)}],settlements:[{id:'s',closedAt:at(14),status:'closed',auditSnapshot:{capturedAt:at(14),mainBalanceAfter:1000,walletsAfter:[{...wallet,balance:20}]}}]}
  const r=audit(s,{...options,now:new Date('2026-12-19T16:00:00Z')})
  assert.equal(r.currencyReconciliations.find(x=>x.currency==='EGP').status,'unverifiable')
})
test('An explicitly counted zero differs from a missing count',()=>{
  const r=audit({...base,dailyClosures:[count(0,undefined)]},options)
  const egp=r.currencyReconciliations.find(x=>x.currency==='EGP')
  assert.equal(egp.status,'matched')
  assert.equal(egp.actualClosing,0)
})
