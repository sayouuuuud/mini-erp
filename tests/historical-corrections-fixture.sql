-- Synthetic data reproducing the approved amounts and linking references only.
INSERT INTO public.balance_withdrawals(id,data) VALUES ('WD082955','{
  "id":"WD082955","status":"completed","partyId":"cust_1797470643498","partyType":"customer",
  "createdAt":"2026-12-17T04:18:02.955Z","totalAmount":15.17,
  "items":[{"id":"item_1797481082955_cb","amount":15.17,"walletType":"cashback","balanceBefore":15.17,"balanceAfter":0}]
}');
INSERT INTO public.customers(id,data) VALUES
 ('cust_1797470643498','{"id":"cust_1797470643498","cashbackBalance":15.17,"balance":0,"accountBalance":0}'),
 ('cust_1797469411107','{"id":"cust_1797469411107","cashbackBalance":0.53,"balance":0,"accountBalance":0}'),
 ('fixture-customer','{"id":"fixture-customer","cashbackBalance":17.76,"balance":0,"accountBalance":0}');
INSERT INTO public.safe_transactions(id,data) VALUES
 ('st_1797480690569_q4w2','{"type":"cash_in","amount":3489.78,"category":"shift_distribution","currency":"EGP","createdAt":"2026-12-17T04:11:30.569Z"}'),
 ('st_1797481082958_st64','{"type":"cash_out","amount":15.17,"category":"expense","currency":"EGP","balanceBefore":3489.78,"balanceAfter":3474.61,"referenceId":"WD082955","operationNumber":"WD082955","createdAt":"2026-12-17T04:18:02.958Z"}'),
 ('st_1797481631437_i855','{"type":"cash_in","amount":172.47,"category":"treasury_transfer","currency":"EGP","createdAt":"2026-12-17T04:27:11.437Z"}');
INSERT INTO public.store_wallets(id,data) VALUES
 ('treasury_cashback','{"id":"treasury_cashback","type":"treasury","treasuryKind":"cashback","currency":"EGP","balance":38.75}'),
 ('treasury_profits','{"id":"treasury_profits","type":"treasury","treasuryKind":"profits","currency":"EGP","balance":0}'),
 ('treasury_referrals','{"id":"treasury_referrals","type":"treasury","treasuryKind":"referrals","currency":"EGP","balance":0}'),
 ('treasury_trust','{"id":"treasury_trust","type":"treasury","treasuryKind":"trust","currency":"EGP","balance":0}'),
 ('treasury_operating_expenses','{"id":"treasury_operating_expenses","type":"treasury","treasuryKind":"operating_expenses","currency":"EGP","balance":174}'),
 ('w_1797465163098','{"id":"w_1797465163098","type":"operating","currency":"EGP","balance":47.18}');
INSERT INTO public.store_wallet_transactions(id,data) VALUES
 ('wtx_18cdc262-0ee5-4852-a025-6e96676f432a','{"walletId":"treasury_cashback","type":"deposit","amount":38.75,"balanceAfter":38.75}'),
 ('wtx_12f0238a-acb9-474e-af50-8b642671adb0','{"walletId":"w_cashback","type":"withdrawal","amount":15.17,"sourceType":"cashback","referenceNumber":"WD082955","balanceBefore":23.58,"balanceAfter":8.41}'),
 ('wtx_6b8568c5-7493-46be-87a9-d9d583e5ece0','{"walletId":"w_profits","sourceType":"ticket","referenceNumber":"JKR-2026-9370","type":"withdrawal","amount":3.29,"balanceAfter":-3.29}'),
 ('wtx_ce6cd6b6-5884-4120-9bab-ca3ac94c4ad8','{"walletId":"w_1797465163098","type":"deposit","amount":47.18,"referenceNumber":"JKR-2026-9370"}'),
 ('fixture-profit-transfer','{"walletId":"w_profits","type":"withdrawal","sourceType":"manual_withdrawal","amount":172.47}');
INSERT INTO public.tickets(id,data) VALUES
 ('tkt_1797481661665','{"id":"tkt_1797481661665","ticketNumber":"JKR-2026-9370","department":"customers","status":"completed","createdAt":"2026-12-17T04:27:41.665Z",
   "customerId":"cust_1797469411107","totalProductsAmount":53,"requiredAmount":47.18,"receivedAmount":47.18,
   "cashbackUsed":5.82,"totalCostAmount":43.9425,"fixedCostAmount":6,"cashbackEarned":0.53,
   "referralCommissionEarned":0,"referralBalanceUsed":0,"accountBalanceUsed":0,"netProfit":-3.29,
   "totalProfitMargin":-3.29,"profitSynced":true,"cashbackSynced":true,"shortageAmount":0,"overpaymentAmount":0,
   "pricingSnapshot":{"snapshotId":"snp_1797481661665","actualFIFOCostEGP":43.9425,"fixedCostEGP":6,
   "cashbackAmountEGP":0.53,"referralAmountEGP":0.53,"appliedDiscountEGP":5.82,"totalDeductionsEGP":1.06,
   "netCompanyProfitEGP":-3.29,"netProfitEGP":-3.82,"netCollectedFromCustomerEGP":47.18,
   "distributionSummary":{"referralLiability":0.53,"cashbackLiability":0.53,"netRetainedProfit":-3.82}}}'),
 ('fixture-settled-ticket','{"id":"fixture-settled-ticket","status":"completed","netProfit":172.47,"shiftSettlementId":"settle_e2813858-2dcd-4139-8e70-1d90e42f1756"}'),
 ('fixture-other-ticket','{"id":"fixture-other-ticket","status":"canceled","netProfit":0}');
INSERT INTO public.shift_settlements(id,data) VALUES
 ('settle_e2813858-2dcd-4139-8e70-1d90e42f1756','{"status":"closed","closedAt":"2026-12-17T04:11:30.569Z","ticketIds":["fixture-settled-ticket"],"totalProfit":172.47}');
INSERT INTO public.system_kv(key,value) VALUES
 ('settings','{"vaultInitialBalance":0}'),('nzm_jkr_settings','{"vaultInitialBalance":0}');
INSERT INTO public.system_kv (key,value)
SELECT key, '[
  {"id":"fixture-credit","walletType":"cashback","customerId":"cust_1797470643498","type":"earned","amount":15.17},
  {"id":"wtx_9a8bff79-3bf6-46ad-b709-e063ff1d494d","customerId":"cust_1797470643498","walletType":"cashback","type":"redeemed","orderNumber":"WD082955","amount":15.17,"balanceAfter":0},
  {"id":"fixture-credit-two","walletType":"cashback","customerId":"cust_1797469411107","type":"earned","amount":5.82},
  {"id":"fixture-credit-three","walletType":"cashback","customerId":"fixture-customer","type":"earned","amount":17.76},
  {"id":"wtx_4b749f21-1e03-4d3f-bf46-e5c76dccff7a","customerId":"cust_1797469411107","orderNumber":"JKR-2026-9370","walletType":"cashback","type":"redeemed","amount":5.82,"balanceAfter":0},
  {"id":"wtx_1e485010-ffaf-4b1e-bc65-2a96c3460670","customerId":"cust_1797469411107","orderNumber":"JKR-2026-9370","walletType":"cashback","type":"earned","amount":0.53,"balanceAfter":0.53}
]'::jsonb FROM unnest(array['cashback','nzm_jkr_cashback']) key;
