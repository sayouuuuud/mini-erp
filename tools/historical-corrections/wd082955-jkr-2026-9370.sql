-- One-off psql script for the two references approved in the 2026-12-19 audit.
-- Defaults to rolling back. Keep outside supabase/migrations.
\set ON_ERROR_STOP on
\if :{?historical_apply}
\else
  \set historical_apply false
\endif

BEGIN;
SET LOCAL TIME ZONE 'Africa/Cairo';
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- Serialize this batch with other financial writes and with another run of
-- this script. SHARE locks protect read-only dependencies from drift.
LOCK TABLE public.audit_logs, public.balance_withdrawals, public.customers,
  public.safe_transactions, public.store_wallet_transactions, public.store_wallets,
  public.tickets IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.daily_closures, public.expenses, public.shift_settlements,
  public.system_kv IN SHARE MODE;

DO $correction$
DECLARE
  wd_ref constant text := 'hist:withdrawal:customers:WD082955:reclass-v1';
  profit_ref constant text := 'hist:ticket:customers:JKR-2026-9370:profit-v1';
  wd_id constant text := 'WD082955';
  ticket_id constant text := 'tkt_1797481661665';
  customer_id constant text := 'cust_1797470643498';
  safe_id constant text := 'st_1797481082958_st64';
  cb_id constant text := 'wtx_12f0238a-acb9-474e-af50-8b642671adb0';
  profit_id constant text := 'wtx_6b8568c5-7493-46be-87a9-d9d583e5ece0';
  rights_id constant text := 'wtx_9a8bff79-3bf6-46ad-b709-e063ff1d494d';
  item_id constant text := 'item_1797481082955_cb';
  cb_treasury constant text := 'treasury_cashback';
  treasury_post_id constant text := wd_ref || ':treasury';
  safe_post_id constant text := wd_ref || ':main';
  actor constant text := 'تصحيح تاريخي معتمد 2026-12-19';
  stamp constant timestamptz := statement_timestamp();
  stamp_json constant text := to_char(stamp AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
  wd jsonb;
  main_out jsonb;
  cb_post jsonb;
  treasury jsonb;
  profile jsonb;
  rights jsonb;
  rights_alias jsonb;
  ticket jsonb;
  snap jsonb;
  old_profit jsonb;
  profit_patch jsonb;
  snap_patch jsonb;
  treasury_patch jsonb;
  main_balance numeric;
  rights_balance numeric;
  amount constant numeric := 15.17;
  profit numeric;
  markers integer;
BEGIN
  SELECT count(*) INTO markers FROM public.audit_logs WHERE id IN (wd_ref, profit_ref);
  IF markers <> 0 THEN
    IF markers = 2
       AND EXISTS (SELECT 1 FROM public.audit_logs WHERE id = wd_ref AND data->>'entityId' = wd_id AND data->>'correctionRef' = wd_ref)
       AND EXISTS (SELECT 1 FROM public.audit_logs WHERE id = profit_ref AND data->>'entityId' = ticket_id AND data->>'correctionRef' = profit_ref)
       AND EXISTS (SELECT 1 FROM public.safe_transactions WHERE id = safe_post_id AND data @> jsonb_build_object('referenceId', wd_ref, 'type', 'cash_in', 'amount', amount))
       AND EXISTS (SELECT 1 FROM public.store_wallet_transactions WHERE id = treasury_post_id AND data @> jsonb_build_object('correctionRef', wd_ref, 'walletId', cb_treasury, 'type', 'withdrawal', 'amount', amount)) THEN
      RAISE NOTICE 'Already applied. No changes made.';
      RETURN;
    END IF;
    RAISE EXCEPTION 'Historical correction markers or postings are incomplete. Review before retry.';
  END IF;

  SELECT data INTO STRICT wd FROM public.balance_withdrawals WHERE id = wd_id;
  SELECT data INTO STRICT main_out FROM public.safe_transactions WHERE id = safe_id;
  SELECT data INTO STRICT cb_post FROM public.store_wallet_transactions WHERE id = cb_id;
  SELECT data INTO STRICT treasury FROM public.store_wallets WHERE id = cb_treasury;
  SELECT data INTO STRICT profile FROM public.customers WHERE id = customer_id;
  SELECT value INTO STRICT rights FROM public.system_kv WHERE key = 'nzm_jkr_cashback';
  SELECT value INTO STRICT rights_alias FROM public.system_kv WHERE key = 'cashback';
  SELECT data INTO STRICT ticket FROM public.tickets WHERE id = ticket_id;
  SELECT data INTO STRICT old_profit FROM public.store_wallet_transactions WHERE id = profit_id;

  IF NOT wd @> jsonb_build_object('status','completed','partyId',customer_id,'partyType','customer','totalAmount',amount)
     OR jsonb_typeof(wd->'items') IS DISTINCT FROM 'array'
     OR jsonb_array_length(wd->'items') <> 1
     OR NOT (wd->'items'->0) @> jsonb_build_object('id',item_id,'walletType','cashback','amount',amount,'balanceBefore',amount,'balanceAfter',0)
     OR (wd->'items'->0) ?| array['sourceTreasuryId','treasuryTransactionId','reversalTreasuryTransactionId','reversalCustomerTransactionId']
     OR NOT main_out @> jsonb_build_object('type','cash_out','currency','EGP','category','expense','referenceId',wd_id,'operationNumber',wd_id,'amount',amount,'balanceBefore',3489.78,'balanceAfter',3474.61)
     OR NOT cb_post @> jsonb_build_object('walletId','w_cashback','type','withdrawal','sourceType','cashback','referenceNumber',wd_id,'amount',amount,'balanceBefore',23.58,'balanceAfter',8.41)
     OR NOT treasury @> '{"type":"treasury","treasuryKind":"cashback","currency":"EGP","balance":38.75}'::jsonb
     OR (profile->>'cashbackBalance')::numeric IS DISTINCT FROM amount THEN
    RAISE EXCEPTION 'WD082955 differs from approved withdrawal, ledger, treasury or profile evidence';
  END IF;

  -- This plan is tied to the cash state in the approved audit.
  -- An additional unrelated cash movement, closure or expense needs reconciliation first.
  IF (SELECT count(*) FROM public.safe_transactions) <> 3
     OR EXISTS (SELECT 1 FROM public.safe_transactions WHERE data->>'type' NOT IN ('cash_in','cash_out') OR data->>'currency' IS DISTINCT FROM 'EGP')
     OR NOT EXISTS (SELECT 1 FROM public.safe_transactions WHERE id='st_1797480690569_q4w2' AND data @> '{"type":"cash_in","amount":3489.78,"category":"shift_distribution"}')
     OR NOT EXISTS (SELECT 1 FROM public.safe_transactions WHERE id='st_1797481631437_i855' AND data @> '{"type":"cash_in","amount":172.47,"category":"treasury_transfer"}')
     OR EXISTS (SELECT 1 FROM public.system_kv WHERE key IN ('settings','nzm_jkr_settings') AND (value->>'vaultInitialBalance')::numeric IS DISTINCT FROM 0)
     OR (SELECT count(*) FROM public.system_kv WHERE key IN ('settings','nzm_jkr_settings')) <> 2
     OR EXISTS (SELECT 1 FROM public.expenses WHERE data::text ILIKE '%WD082955%')
     OR EXISTS (SELECT 1 FROM public.daily_closures WHERE coalesce(nullif(data->>'closedAt','')::timestamptz,created_at) >= '2026-12-17T04:18:02.955Z')
     OR EXISTS (SELECT 1 FROM public.store_wallet_transactions WHERE id <> cb_id AND
       (data->>'referenceNumber' ILIKE '%WD082955%' OR data->>'referenceNumber' ILIKE '%hist:ticket:customers:JKR-2026-9370:%'))
     OR (SELECT count(*) FROM public.store_wallet_transactions WHERE data->>'walletId'=cb_treasury) <> 1
     OR NOT EXISTS (SELECT 1 FROM public.store_wallet_transactions
       WHERE id='wtx_18cdc262-0ee5-4852-a025-6e96676f432a'
         AND data @> '{"walletId":"treasury_cashback","type":"deposit","amount":38.75,"balanceAfter":38.75}')
     THEN
    RAISE EXCEPTION 'Audit cash state or withdrawal linkage changed. Review before applying';
  END IF;
  SELECT sum(CASE data->>'type' WHEN 'cash_in' THEN 1 ELSE -1 END * (data->>'amount')::numeric)
    INTO main_balance FROM public.safe_transactions;
  IF main_balance IS DISTINCT FROM 3647.08 THEN
    RAISE EXCEPTION 'Main vault no longer matches the approved audit';
  END IF;

  IF rights IS DISTINCT FROM rights_alias OR jsonb_typeof(rights) IS DISTINCT FROM 'array'
     OR (SELECT count(*) FROM jsonb_array_elements(rights) row_data
          WHERE row_data->>'orderNumber'=wd_id) <> 1
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(rights) row_data
          WHERE row_data @> jsonb_build_object('id',rights_id,'customerId',customer_id,'walletType','cashback',
            'type','redeemed','orderNumber',wd_id,'amount',amount,'balanceAfter',0)
            AND coalesce(row_data->>'fraudExcluded','false')='false')
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(rights) row_data WHERE row_data->>'orderNumber' LIKE wd_id || ':rev%') THEN
    RAISE EXCEPTION 'Customer rights archives or original debit differ from approved evidence';
  END IF;
  SELECT coalesce(sum(CASE
    WHEN row_data->>'fraudExcluded'='true' THEN 0
    WHEN row_data->>'type'='adjustment' THEN (row_data->>'amount')::numeric
    WHEN row_data->>'type' IN ('earned','credit','bonus','commission') THEN abs((row_data->>'amount')::numeric)
    ELSE -abs((row_data->>'amount')::numeric)
  END),0) INTO rights_balance FROM jsonb_array_elements(rights) row_data
  WHERE row_data->>'customerId'=customer_id AND row_data->>'walletType'='cashback';
  IF rights_balance IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'Customer entitlement changed since the audit';
  END IF;

  snap := ticket->'pricingSnapshot';
  IF NOT ticket @> '{"ticketNumber":"JKR-2026-9370","department":"customers","status":"completed",
       "customerId":"cust_1797469411107","totalProductsAmount":53,"requiredAmount":47.18,"receivedAmount":47.18,
       "cashbackUsed":5.82,"totalCostAmount":43.9425,"fixedCostAmount":6,"cashbackEarned":0.53,
       "referralCommissionEarned":0,"referralBalanceUsed":0,"accountBalanceUsed":0,"netProfit":-3.29,
       "totalProfitMargin":-3.29,"profitSynced":true,"cashbackSynced":true,"shortageAmount":0,"overpaymentAmount":0}'::jsonb
     OR snap IS NULL
     OR NOT snap @> '{"snapshotId":"snp_1797481661665","actualFIFOCostEGP":43.9425,"fixedCostEGP":6,
       "cashbackAmountEGP":0.53,"referralAmountEGP":0.53,"appliedDiscountEGP":5.82,"totalDeductionsEGP":1.06,
       "netCompanyProfitEGP":-3.29,"netProfitEGP":-3.82,"distributionSummary":{"referralLiability":0.53,"netRetainedProfit":-3.82}}'::jsonb
     OR coalesce((ticket->>'couponDiscountAmount')::numeric,0) <> 0
     OR nullif(ticket->>'shiftSettlementId','') IS NOT NULL
     OR coalesce(ticket->'refundDetails','null') <> 'null'::jsonb
     OR EXISTS (SELECT 1 FROM public.shift_settlements WHERE data::text ILIKE ANY(array['%'||ticket_id||'%','%JKR-2026-9370%']))
     OR (SELECT count(*) FROM jsonb_array_elements(rights) x WHERE x->>'orderNumber'='JKR-2026-9370') <> 2
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(rights) x WHERE x @>
       '{"id":"wtx_4b749f21-1e03-4d3f-bf46-e5c76dccff7a","customerId":"cust_1797469411107",
        "orderNumber":"JKR-2026-9370","walletType":"cashback","type":"redeemed","amount":5.82,"balanceAfter":0}')
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(rights) x WHERE x @>
       '{"id":"wtx_1e485010-ffaf-4b1e-bc65-2a96c3460670","customerId":"cust_1797469411107",
        "orderNumber":"JKR-2026-9370","walletType":"cashback","type":"earned","amount":0.53,"balanceAfter":0.53}')
     OR NOT old_profit @> '{"walletId":"w_profits","sourceType":"ticket","referenceNumber":"JKR-2026-9370","type":"withdrawal","amount":3.29,"balanceAfter":-3.29}'::jsonb
     OR (SELECT count(*) FROM public.store_wallet_transactions WHERE data->>'walletId'='w_profits'
         AND (data->>'referenceNumber'='JKR-2026-9370' OR data->>'sourceTicketId'=ticket_id)) <> 1
     OR NOT EXISTS (SELECT 1 FROM public.store_wallet_transactions
         WHERE id='wtx_ce6cd6b6-5884-4120-9bab-ca3ac94c4ad8'
           AND data @> '{"type":"deposit","amount":47.18,"walletId":"w_1797465163098","referenceNumber":"JKR-2026-9370"}')
     THEN
    RAISE EXCEPTION 'JKR-2026-9370 differs from the approved ticket, snapshot, collection or settlement evidence';
  END IF;

  profit := round((ticket->>'totalProductsAmount')::numeric - (snap->>'actualFIFOCostEGP')::numeric
    - (ticket->>'fixedCostAmount')::numeric - (ticket->>'cashbackEarned')::numeric
    - (ticket->>'referralCommissionEarned')::numeric,2);
  IF profit <> 2.53 OR profit - (ticket->>'netProfit')::numeric <> 5.82 THEN
    RAISE EXCEPTION 'Unexpected profit delta';
  END IF;

  -- Keep the original outflow and its amount/date. Reclassify only the expense
  -- label used by the current cash reports. Store the prior value in audit_logs.
  UPDATE public.safe_transactions SET
    data = data || jsonb_build_object('category','treasury_transfer','historicalCorrectionRef',wd_ref),
    updated_at = stamp
  WHERE id = safe_id;

  INSERT INTO public.safe_transactions(id,data,created_at,updated_at) VALUES
    (safe_post_id,jsonb_build_object('id',safe_post_id,'createdAt',stamp_json,'type','cash_in',
      'amount',amount,'category','treasury_transfer','currency','EGP','referenceId',wd_ref,'operationNumber',wd_ref,
      'description','نقل عبء السحب WD082955 من الرئيسية إلى خزنة الكاش باك',
      'performedBy',actor,'balanceBefore',main_balance,'balanceAfter',main_balance+amount,
      'originalSafeTransactionId',safe_id),stamp,stamp);

  treasury_patch := jsonb_build_object('balance',38.75-amount,
    'totalWithdrawn',coalesce((treasury->>'totalWithdrawn')::numeric,0)+amount,
    'monthlyWithdrawn',coalesce((treasury->>'monthlyWithdrawn')::numeric,0)+amount,
    'dailySent',coalesce((treasury->>'dailySent')::numeric,0)+amount,
    'monthlySent',coalesce((treasury->>'monthlySent')::numeric,0)+amount,'updatedAt',stamp_json);
  UPDATE public.store_wallets SET data=data||treasury_patch,updated_at=stamp WHERE id=cb_treasury;
  INSERT INTO public.store_wallet_transactions(id,data,created_at,updated_at) VALUES
    (treasury_post_id,jsonb_build_object('id',treasury_post_id,'createdAt',stamp_json,'type','withdrawal',
      'walletId',cb_treasury,'walletName',coalesce(treasury->>'name','خزنة الكاش باك'),'amount',amount,
      'currency','EGP','sourceType','transfer','referenceNumber',wd_id||':out:'||cb_treasury||':'||item_id,
      'correctionRef',wd_ref,'targetWalletId','vault_main','balanceBefore',38.75,'balanceAfter',38.75-amount,
      'description','إعادة تخصيص نقد السحب التاريخي WD082955','performedBy',
      jsonb_build_object('id',wd_ref,'name',actor,'role','admin')),stamp,stamp);

  -- Link the original withdrawal to its corrected cash source; the existing
  -- customer redemption stays the only debit of the entitlement.
  UPDATE public.balance_withdrawals SET data=jsonb_set(data,'{items,0}',(wd->'items'->0)
    || jsonb_build_object('sourceTreasuryId',cb_treasury,'treasuryTransactionId',treasury_post_id,
       'customerTransactionId',rights_id,'systemWalletTransactionId',cb_id,'historicalCorrectionRef',wd_ref)),
    updated_at=stamp WHERE id=wd_id;
  UPDATE public.customers SET data=jsonb_set(data,'{cashbackBalance}',to_jsonb(rights_balance)),updated_at=stamp WHERE id=customer_id;
  UPDATE public.store_wallet_transactions SET data=data||jsonb_build_object('balanceBefore',38.75,
    'balanceAfter',23.58,'reclassifiedToTreasuryAt',stamp_json,'historicalCorrectionRef',wd_ref),
    updated_at=stamp WHERE id=cb_id;

  snap_patch := jsonb_build_object('netCompanyProfitEGP',profit,'netProfitEGP',profit,
    'appliedDiscountEGP',0,'referralAmountEGP',0,'totalDeductionsEGP',0.53,
    'netMarginPercent',round(profit / (ticket->>'totalProductsAmount')::numeric * 100,1),
    'distributionSummary',(snap->'distributionSummary')||jsonb_build_object('referralLiability',0,'netRetainedProfit',profit));
  profit_patch := jsonb_build_object('netProfit',profit,'totalProfitMargin',profit,'pricingSnapshot',snap||snap_patch,
    'historicalCorrectionRef',profit_ref);
  UPDATE public.tickets SET data=data||profit_patch,updated_at=stamp WHERE id=ticket_id;
  -- The current w_profits projection derives this contribution from tickets.
  -- Keep the original raw posting as audit evidence and annotate its replacement.
  UPDATE public.store_wallet_transactions SET data=data||jsonb_build_object('auditOnly',true,
    'historicalCorrectionRef',profit_ref,'supersededByTicketContribution',ticket_id),
    updated_at=stamp WHERE id=profit_id;

  INSERT INTO public.audit_logs(id,data,created_at,updated_at) VALUES
    (wd_ref,jsonb_build_object('id',wd_ref,'actionType','edit','entityType','withdrawal','entityId',wd_id,
      'entityTitle',wd_id,'department','المالية','userId',wd_ref,'userName',actor,'userRole','admin','timestamp',stamp_json,
      'correctionRef',wd_ref,'details','إعادة تخصيص السحب، دون حركة جديدة في دفتر حقوق العميل',
      'before',jsonb_build_object('safeCategory',main_out->>'category','withdrawalItem',wd->'items'->0,
         'cashbackBalance',profile->'cashbackBalance','mainBalance',main_balance,'treasuryBalance',treasury->'balance',
         'systemBalanceBefore',cb_post->'balanceBefore','systemBalanceAfter',cb_post->'balanceAfter'),
      'after',jsonb_build_object('safeCategory','treasury_transfer','cashbackBalance',rights_balance,'mainBalance',main_balance+amount,
         'treasuryBalance',38.75-amount,'mainPostingId',safe_post_id,'treasuryPostingId',treasury_post_id)),stamp,stamp),
    (profit_ref,jsonb_build_object('id',profit_ref,'actionType','edit','entityType','ticket','entityId',ticket_id,
      'entityTitle','JKR-2026-9370','department','المالية','userId',profit_ref,'userName',actor,'userRole','admin','timestamp',stamp_json,
      'correctionRef',profit_ref,'details','تصحيح ربح التذكرة ومساهمتها المشتقة دون حركة نقدية أو قيد ربح إضافي',
      'before',jsonb_build_object('netProfit',ticket->'netProfit','totalProfitMargin',ticket->'totalProfitMargin',
         'pricingSnapshot',snap,'originalProfitPostingId',profit_id),
      'after',jsonb_build_object('netProfit',profit,'profitDelta',5.82,'pricingSnapshotFields',snap_patch)),stamp,stamp);

  RAISE NOTICE 'WD082955 main +15.17, cashback treasury -15.17, cash net 0.00. JKR-2026-9370 profit +5.82.';
END
$correction$;

\if :historical_apply
  COMMIT;
\else
  ROLLBACK;
  \echo Preview complete. All changes rolled back.
\endif
