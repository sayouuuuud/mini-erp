-- Server-side atomic validation for ticket credit reservations, balance withdrawals,
-- withdrawal cancellations, treasury transfers, and distribution_v2 shift closures.
-- Note: erp_private.commit_changes calls validate_shift_distribution BEFORE writing
-- p_changes to public.*; therefore public.* contains pre-batch (before) rows,
-- while p_changes contains post-batch (after) rows.
create or replace function erp_private.validate_shift_distribution(p_changes jsonb, p_actor jsonb)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  c jsonb;
  d jsonb;
  it jsonb;
  orig_it jsonb;
  ticket jsonb;
  updated jsonb;
  prior jsonb;
  expected jsonb;
  sources jsonb;
  cust_before jsonb;
  cust_after jsonb;
  kv_before jsonb;
  kv_after jsonb;
  cust_tx_before jsonb;
  cust_trust_deltas jsonb := '{}'::jsonb;
  cust_overpay_deltas jsonb := '{}'::jsonb;
  cust_shortage_deltas jsonb := '{}'::jsonb;
  cid text;
  delta_tr numeric;
  t_used_cb numeric;
  t_used_rf numeric;
  t_used_trust numeric;
  t_full_cb numeric;
  t_full_rf numeric;
  t_full_trust numeric;
  src_wtype text;
  src_used numeric;
  src_full numeric;
  src_err text;
  claimed_kv_ids text[] := '{}'::text[];
  matched_kv_sum numeric;
  by_id_cnt int;
  untagged_cnt int;
  kv_row jsonb;
  expected_wallets jsonb;
  expected_lines jsonb;
  ticket_line_nets jsonb;
  wallet_lines jsonb;
  receipt record;
  line jsonb;
  line_id text;
  candidate_id text;
  candidate_count integer;
  pos_line_count integer;
  pos_line_sum numeric;
  signed_receipt numeric;
  unique_ticket_number boolean;
  prepaid_wallets jsonb;
  matched_alloc numeric;
  total_alloc numeric;
  share_ratio numeric;
  s record;
  k text;
  wid text;
  ref text;
  wd_id text;
  expected_tid text;
  kv_key_prefix text;
  scope text := coalesce(p_actor->>'_testScope', '');
  goods numeric;
  profit numeric;
  cb numeric;
  rf numeric;
  trust_amount numeric;
  expenses numeric;
  used_cb numeric;
  used_rf numeric;
  used_trust numeric;
  ratio numeric;
  previous_paid numeric;
  received numeric;
  outgoing numeric;
  incoming numeric;
  before_balance numeric;
  after_balance numeric;
  cash_delta numeric := 0;
  expected_cash_delta numeric := 0;
  total_sources numeric;
  total_dest numeric;
  reserved_cb numeric := 0;
  reserved_rf numeric := 0;
  reserved_trust numeric := 0;
  p_chg_res_cb numeric := 0;
  p_chg_res_rf numeric := 0;
  p_chg_res_trust numeric := 0;
  other_res_cb numeric := 0;
  other_res_rf numeric := 0;
  other_res_trust numeric := 0;
  wd_cb numeric := 0;
  wd_rf numeric := 0;
  wd_trust numeric := 0;
  req_amt numeric;
  res_amt numeric;
  item_sum numeric;
  entitlement_before numeric;
  receipt_sum numeric;
  expected_cash numeric;
  with_treasury_cnt int;
  total_items_cnt int;
  orig_safe_cnt int;
  has_distribution boolean := false;
  has_transfer boolean := false;
  has_withdrawal boolean := false;
  has_withdrawal_cancel boolean := false;
  has_credit_increase boolean := false;
  check_cb_inc boolean := false;
  check_rf_inc boolean := false;
  check_trust_inc boolean := false;
  b_cb numeric;
  a_cb numeric;
  b_rf numeric;
  a_rf numeric;
  b_tr numeric;
  a_tr numeric;
  b_ratio numeric;
  a_ratio numeric;
  recognized boolean := false;
begin
  kv_key_prefix := case when scope = '' then '' else scope || ':' end;

  has_distribution := exists(
    select 1 from jsonb_array_elements(p_changes) x
    where x->>'table' = 'shift_settlements'
      and x#>>'{after,settlementMode}' = 'distribution_v2'
  );
  has_transfer := exists(
    select 1 from jsonb_array_elements(p_changes) x
    where x->>'table' = 'safe_transactions'
      and x#>>'{after,category}' = 'treasury_transfer'
      and not coalesce((x->>'exists')::boolean, false)
  );
  has_withdrawal := exists(
    select 1 from jsonb_array_elements(p_changes) x
    where x->>'table' = 'balance_withdrawals'
      and not coalesce((x->>'exists')::boolean, false)
      and x->'after' <> 'null'::jsonb
      and x#>>'{after,status}' = 'completed'
  );
  has_withdrawal_cancel := exists(
    select 1 from jsonb_array_elements(p_changes) x
    where x->>'table' = 'balance_withdrawals'
      and coalesce((x->>'exists')::boolean, false)
      and x->'after' <> 'null'::jsonb
      and x#>>'{before,status}' = 'completed'
      and x#>>'{after,status}' = 'cancelled'
  );
  recognized := has_distribution or has_transfer or has_withdrawal or has_withdrawal_cancel;

  -- Check whether any customer ticket in p_changes increases reserved credit usage.
  for c in select value from jsonb_array_elements(p_changes) where value->>'table' = 'tickets' loop
    prior := coalesce(c->'before', 'null'::jsonb);
    d := coalesce(c->'after', 'null'::jsonb);

    if prior <> 'null'::jsonb
       and coalesce(prior->>'department', '') <> 'dealers'
       and prior->>'shiftSettlementId' is null
       and coalesce(prior->>'status', '') not in ('canceled', 'refunded', 'fraud') then
      b_ratio := case when coalesce((prior->>'receivedAmount')::numeric, (prior->>'requiredAmount')::numeric, 0) > 0
                 then greatest(0, least(1, 1 - coalesce((prior#>>'{refundDetails,amount}')::numeric, 0) / coalesce((prior->>'receivedAmount')::numeric, (prior->>'requiredAmount')::numeric)))
                 else 1 end;
      b_cb := round(coalesce((prior->>'cashbackUsed')::numeric, 0) * b_ratio, 2);
      b_rf := round(coalesce((prior->>'referralBalanceUsed')::numeric, 0) * b_ratio, 2);
      b_tr := case when coalesce((prior->>'creditDeducted')::boolean, false)
                        or (prior->>'creditDeducted' is distinct from 'false'
                            and not (coalesce((prior->>'isReservation')::boolean, false) or coalesce(prior->>'operationMode', '') = 'reservation'))
                   then round(coalesce((prior->>'accountBalanceUsed')::numeric, 0) * b_ratio, 2)
                   else 0 end;
    else
      b_cb := 0; b_rf := 0; b_tr := 0;
    end if;

    if d <> 'null'::jsonb
       and coalesce(d->>'department', '') <> 'dealers'
       and d->>'shiftSettlementId' is null
       and coalesce(d->>'status', '') not in ('canceled', 'refunded', 'fraud') then
      a_ratio := case when coalesce((d->>'receivedAmount')::numeric, (d->>'requiredAmount')::numeric, 0) > 0
                 then greatest(0, least(1, 1 - coalesce((d#>>'{refundDetails,amount}')::numeric, 0) / coalesce((d->>'receivedAmount')::numeric, (d->>'requiredAmount')::numeric)))
                 else 1 end;
      a_cb := round(coalesce((d->>'cashbackUsed')::numeric, 0) * a_ratio, 2);
      a_rf := round(coalesce((d->>'referralBalanceUsed')::numeric, 0) * a_ratio, 2);
      a_tr := case when coalesce((d->>'creditDeducted')::boolean, false)
                        or (d->>'creditDeducted' is distinct from 'false'
                            and not (coalesce((d->>'isReservation')::boolean, false) or coalesce(d->>'operationMode', '') = 'reservation'))
                   then round(coalesce((d->>'accountBalanceUsed')::numeric, 0) * a_ratio, 2)
                   else 0 end;
    else
      a_cb := 0; a_rf := 0; a_tr := 0;
    end if;

    if a_cb > b_cb then check_cb_inc := true; end if;
    if a_rf > b_rf then check_rf_inc := true; end if;
    if a_tr > b_tr then
      check_trust_inc := true;
      if d <> 'null'::jsonb and coalesce(d->>'department', '') <> 'dealers' then
        cid := d->>'customerId';
        if nullif(btrim(coalesce(cid, '')), '') is null or cid <> btrim(cid) then
          raise exception 'erp_ticket_credit_customer_id_required';
        end if;
        delta_tr := round(a_tr - b_tr, 2);
        cust_trust_deltas := jsonb_set(cust_trust_deltas, array[cid], to_jsonb(coalesce((cust_trust_deltas->>cid)::numeric, 0) + delta_tr), true);
        if coalesce((d->>'overpaymentSettled')::boolean, false) and not coalesce((prior->>'overpaymentSettled')::boolean, false) then
          cust_overpay_deltas := jsonb_set(cust_overpay_deltas, array[cid], to_jsonb(coalesce((cust_overpay_deltas->>cid)::numeric, 0) + round(coalesce((d->>'overpaymentAmount')::numeric, 0), 2)), true);
        end if;
        if coalesce((d->>'shortageSettled')::boolean, false) and not coalesce((prior->>'shortageSettled')::boolean, false) then
          cust_shortage_deltas := jsonb_set(cust_shortage_deltas, array[cid], to_jsonb(coalesce((cust_shortage_deltas->>cid)::numeric, 0) + round(coalesce((d->>'shortageAmount')::numeric, 0), 2)), true);
        end if;

        if kv_after is null then
          select coalesce(
            (select x->'after' from jsonb_array_elements(p_changes) x
             where x->>'table' = 'system_kv'
               and regexp_replace(x->>'id', '^nzm_jkr_', '') = 'cashback'
             limit 1),
            (select value from public.system_kv where key in (kv_key_prefix || 'cashback', kv_key_prefix || 'nzm_jkr_cashback') limit 1),
            '[]'::jsonb
          ) into kv_after;
        end if;

        if (
          (select count(*) from public.tickets t
           where t.data->>'ticketNumber' = nullif(d->>'ticketNumber', '')
             and coalesce(t.data->>'_erpTestScope', '') = scope
             and t.id not in (select x->>'id' from jsonb_array_elements(p_changes) x where x->>'table' = 'tickets'))
          +
          (select count(*) from jsonb_array_elements(p_changes) x
           where x->>'table' = 'tickets'
             and x->'after' <> 'null'::jsonb
             and x#>>'{after,ticketNumber}' = nullif(d->>'ticketNumber', ''))
        ) = 1 then
          unique_ticket_number := true;
        else
          unique_ticket_number := false;
        end if;

        if not exists(
          select 1 from jsonb_array_elements(kv_after) row_it
          where not coalesce((row_it->>'fraudExcluded')::boolean, false)
            and row_it->>'customerId' = cid
            and row_it->>'walletType' = 'account_balance'
            and row_it->>'type' = 'redeemed'
            and (
              row_it->>'ticketId' = d->>'id'
              or (nullif(row_it->>'ticketId', '') is null and row_it->>'orderNumber' = nullif(d->>'ticketNumber', '') and unique_ticket_number)
            )
            and round(abs(coalesce((row_it->>'amount')::numeric, 0)) - delta_tr, 2) = 0
        ) then
          raise exception 'erp_ticket_credit_ledger_missing';
        end if;
      end if;
    end if;
  end loop;
  has_credit_increase := check_cb_inc or check_rf_inc or check_trust_inc;

  -- Re-verify customer trust entitlement & post-deduction balance whenever customer ticket trust usage is debited/delivered
  for cid, delta_tr in select key, (value::text)::numeric from jsonb_each(cust_trust_deltas) loop
    select data into cust_before from public.customers where id = cid and coalesce(data->>'_erpTestScope', '') = scope limit 1;
    if cust_before is null then
      raise exception 'erp_ticket_credit_customer_missing';
    end if;
    if round(coalesce((cust_before->>'accountBalance')::numeric, (cust_before->>'balance')::numeric, 0), 2) < delta_tr then
      raise exception 'erp_ticket_credit_insufficient_customer_balance';
    end if;
    select x->'after' into cust_after from jsonb_array_elements(p_changes) x
    where x->>'table' = 'customers' and x->>'id' = cid limit 1;
    if cust_after is null or cust_after = 'null'::jsonb then
      raise exception 'erp_ticket_credit_customer_update_missing';
    end if;
    if round(coalesce((cust_after->>'accountBalance')::numeric, (cust_after->>'balance')::numeric, -1), 2) < -round(coalesce((cust_shortage_deltas->>cid)::numeric, 0), 2) then
      raise exception 'erp_ticket_credit_insufficient_customer_balance';
    end if;
    if round(
      coalesce((cust_after->>'accountBalance')::numeric, (cust_after->>'balance')::numeric, -999999)
      - (
        coalesce((cust_before->>'accountBalance')::numeric, (cust_before->>'balance')::numeric, 0)
        - delta_tr
        + coalesce((cust_overpay_deltas->>cid)::numeric, 0)
        - coalesce((cust_shortage_deltas->>cid)::numeric, 0)
      ),
      2
    ) <> 0 then
      raise exception 'erp_ticket_credit_customer_profile_mismatch';
    end if;
  end loop;

  -- Structural & role checks on treasury wallets and balance_withdrawals
  for c in select value from jsonb_array_elements(p_changes) loop
    if c->>'table' = 'balance_withdrawals' then
      if p_actor->>'role' <> 'admin' then
        raise exception using errcode = '42501', message = 'erp_admin_required';
      end if;
    end if;
    if c->>'table' = 'store_wallets' and (c#>>'{after,type}' = 'treasury' or c#>>'{before,type}' = 'treasury') then
      if p_actor->>'role' <> 'admin' then
        raise exception using errcode = '42501', message = 'erp_admin_required';
      end if;
      if not recognized then
        raise exception 'erp_treasury_funded_operation_required';
      end if;
      d := c->'after';
      if d = 'null'::jsonb
         or d->>'type' is distinct from 'treasury'
         or d->>'currency' is distinct from 'EGP'
         or coalesce((d->>'isSystemWallet')::boolean, false)
         or coalesce(d->>'treasuryKind', '') not in ('profits', 'cashback', 'referrals', 'trust', 'operating_expenses')
         or coalesce((d->>'balance')::numeric, -1) < 0 then
        raise exception 'erp_invalid_treasury';
      end if;
      if c#>>'{before,type}' = 'treasury' and c#>>'{before,treasuryKind}' is distinct from d->>'treasuryKind' then
        raise exception 'erp_treasury_kind_immutable';
      end if;
    end if;
    if c->>'table' = 'shift_settlements'
       and not coalesce((c->>'exists')::boolean, false)
       and c->'after' <> 'null'::jsonb
       and c#>>'{after,settlementMode}' is distinct from 'distribution_v2' then
      raise exception using errcode = 'PT409', message = 'erp_refresh_required_separate_treasuries';
    end if;
  end loop;

  -- Compute post-batch reserved balances (unmodified public.tickets + after-state of modified tickets)
  select
    coalesce(sum(round(coalesce((data->>'cashbackUsed')::numeric, 0) *
      case when coalesce((data->>'receivedAmount')::numeric, (data->>'requiredAmount')::numeric, 0) > 0
           then greatest(0, least(1, 1 - coalesce((data#>>'{refundDetails,amount}')::numeric, 0) / coalesce((data->>'receivedAmount')::numeric, (data->>'requiredAmount')::numeric)))
           else 1 end, 2)), 0),
    coalesce(sum(round(coalesce((data->>'referralBalanceUsed')::numeric, 0) *
      case when coalesce((data->>'receivedAmount')::numeric, (data->>'requiredAmount')::numeric, 0) > 0
           then greatest(0, least(1, 1 - coalesce((data#>>'{refundDetails,amount}')::numeric, 0) / coalesce((data->>'receivedAmount')::numeric, (data->>'requiredAmount')::numeric)))
           else 1 end, 2)), 0),
    coalesce(sum(
      case when coalesce((data->>'creditDeducted')::boolean, false)
                or (data->>'creditDeducted' is distinct from 'false'
                    and not (coalesce((data->>'isReservation')::boolean, false) or coalesce(data->>'operationMode', '') = 'reservation'))
           then round(coalesce((data->>'accountBalanceUsed')::numeric, 0) *
             case when coalesce((data->>'receivedAmount')::numeric, (data->>'requiredAmount')::numeric, 0) > 0
                  then greatest(0, least(1, 1 - coalesce((data#>>'{refundDetails,amount}')::numeric, 0) / coalesce((data->>'receivedAmount')::numeric, (data->>'requiredAmount')::numeric)))
                  else 1 end, 2)
           else 0 end), 0)
  into reserved_cb, reserved_rf, reserved_trust
  from public.tickets
  where coalesce(data->>'department', '') <> 'dealers'
    and data->>'shiftSettlementId' is null
    and coalesce(data->>'status', '') not in ('canceled', 'refunded', 'fraud')
    and coalesce(data->>'_erpTestScope', '') = scope
    and id not in (select x->>'id' from jsonb_array_elements(p_changes) x where x->>'table' = 'tickets');

  select
    coalesce(sum(round(coalesce((x#>>'{after,cashbackUsed}')::numeric, 0) *
      case when coalesce((x#>>'{after,receivedAmount}')::numeric, (x#>>'{after,requiredAmount}')::numeric, 0) > 0
           then greatest(0, least(1, 1 - coalesce((x#>>'{after,refundDetails,amount}')::numeric, 0) / coalesce((x#>>'{after,receivedAmount}')::numeric, (x#>>'{after,requiredAmount}')::numeric)))
           else 1 end, 2)), 0),
    coalesce(sum(round(coalesce((x#>>'{after,referralBalanceUsed}')::numeric, 0) *
      case when coalesce((x#>>'{after,receivedAmount}')::numeric, (x#>>'{after,requiredAmount}')::numeric, 0) > 0
           then greatest(0, least(1, 1 - coalesce((x#>>'{after,refundDetails,amount}')::numeric, 0) / coalesce((x#>>'{after,receivedAmount}')::numeric, (x#>>'{after,requiredAmount}')::numeric)))
           else 1 end, 2)), 0),
    coalesce(sum(
      case when coalesce((x#>>'{after,creditDeducted}')::boolean, false)
                or (x#>>'{after,creditDeducted}' is distinct from 'false'
                    and not (coalesce((x#>>'{after,isReservation}')::boolean, false) or coalesce(x#>>'{after,operationMode}', '') = 'reservation'))
           then round(coalesce((x#>>'{after,accountBalanceUsed}')::numeric, 0) *
             case when coalesce((x#>>'{after,receivedAmount}')::numeric, (x#>>'{after,requiredAmount}')::numeric, 0) > 0
                  then greatest(0, least(1, 1 - coalesce((x#>>'{after,refundDetails,amount}')::numeric, 0) / coalesce((x#>>'{after,receivedAmount}')::numeric, (x#>>'{after,requiredAmount}')::numeric)))
                  else 1 end, 2)
           else 0 end), 0)
  into p_chg_res_cb, p_chg_res_rf, p_chg_res_trust
  from jsonb_array_elements(p_changes) x
  where x->>'table' = 'tickets'
    and x->'after' <> 'null'::jsonb
    and coalesce(x#>>'{after,department}', '') <> 'dealers'
    and x#>>'{after,shiftSettlementId}' is null
    and coalesce(x#>>'{after,status}', '') not in ('canceled', 'refunded', 'fraud');

  reserved_cb := round(reserved_cb + p_chg_res_cb, 2);
  reserved_rf := round(reserved_rf + p_chg_res_rf, 2);
  reserved_trust := round(reserved_trust + p_chg_res_trust, 2);

  -- Enforce funded treasury coverage whenever cashier or admin increases credit usage on a customer ticket
  if has_credit_increase then
    if check_cb_inc then
      select coalesce(
        (select (x#>>'{after,balance}')::numeric from jsonb_array_elements(p_changes) x where x->>'table' = 'store_wallets' and x->>'id' = 'treasury_cashback' limit 1),
        (select (data->>'balance')::numeric from public.store_wallets where id = 'treasury_cashback' and coalesce(data->>'_erpTestScope', '') = scope),
        0
      ) into after_balance;
      if coalesce(after_balance, 0) < reserved_cb then
        raise exception 'erp_treasury_reserved_balance_breach';
      end if;
    end if;
    if check_rf_inc then
      select coalesce(
        (select (x#>>'{after,balance}')::numeric from jsonb_array_elements(p_changes) x where x->>'table' = 'store_wallets' and x->>'id' = 'treasury_referrals' limit 1),
        (select (data->>'balance')::numeric from public.store_wallets where id = 'treasury_referrals' and coalesce(data->>'_erpTestScope', '') = scope),
        0
      ) into after_balance;
      if coalesce(after_balance, 0) < reserved_rf then
        raise exception 'erp_treasury_reserved_balance_breach';
      end if;
    end if;
    if check_trust_inc then
      select coalesce(
        (select (x#>>'{after,balance}')::numeric from jsonb_array_elements(p_changes) x where x->>'table' = 'store_wallets' and x->>'id' = 'treasury_trust' limit 1),
        (select (data->>'balance')::numeric from public.store_wallets where id = 'treasury_trust' and coalesce(data->>'_erpTestScope', '') = scope),
        0
      ) into after_balance;
      if coalesce(after_balance, 0) < reserved_trust then
        raise exception 'erp_treasury_reserved_balance_breach';
      end if;
    end if;
  end if;

  if not recognized then
    return;
  end if;
  if p_actor->>'role' <> 'admin' then
    raise exception using errcode = '42501', message = 'erp_admin_required';
  end if;

  -- Cash conservation: expected delta is 0 for distributions & internal transfers,
  -- -totalAmount for completed withdrawals, and +totalAmount for cancelled withdrawals.
  for c in select value from jsonb_array_elements(p_changes) loop
    if c->>'table' = 'store_wallets'
       and (c#>>'{after,type}' in ('operating', 'treasury') or c#>>'{before,type}' in ('operating', 'treasury'))
       and not coalesce((c#>>'{after,isSystemWallet}')::boolean, (c#>>'{before,isSystemWallet}')::boolean, false) then
      if coalesce(c#>>'{after,currency}', c#>>'{before,currency}') <> 'EGP' then
        raise exception 'erp_distribution_currency_mismatch';
      end if;
      cash_delta := cash_delta + coalesce((c#>>'{after,balance}')::numeric, 0) - coalesce((c#>>'{before,balance}')::numeric, 0);
    elsif c->>'table' = 'safe_transactions' then
      if coalesce(c#>>'{after,currency}', c#>>'{before,currency}', 'EGP') <> 'EGP' then
        raise exception 'erp_distribution_currency_mismatch';
      end if;
      cash_delta := cash_delta
        + case c#>>'{after,type}' when 'cash_in' then coalesce((c#>>'{after,amount}')::numeric, 0) when 'cash_out' then -abs(coalesce((c#>>'{after,amount}')::numeric, 0)) else 0 end
        - case c#>>'{before,type}' when 'cash_in' then coalesce((c#>>'{before,amount}')::numeric, 0) when 'cash_out' then -abs(coalesce((c#>>'{before,amount}')::numeric, 0)) else 0 end;
    elsif c->>'table' = 'balance_withdrawals' and not coalesce((c->>'exists')::boolean, false) and c->'after' <> 'null'::jsonb and c#>>'{after,status}' = 'completed' then
      expected_cash_delta := expected_cash_delta - coalesce((c#>>'{after,totalAmount}')::numeric, 0);
    elsif c->>'table' = 'balance_withdrawals' and coalesce((c->>'exists')::boolean, false) and c#>>'{before,status}' = 'completed' and c#>>'{after,status}' = 'cancelled' then
      expected_cash_delta := expected_cash_delta + coalesce((c#>>'{after,totalAmount}')::numeric, 0);
    end if;
  end loop;
  if round(cash_delta - expected_cash_delta, 2) <> 0 then
    raise exception 'erp_distribution_cash_not_conserved';
  end if;

  -- Validate shift distribution close (strict receipt matching + other-ticket reserved protection).
  for c in select value from jsonb_array_elements(p_changes) where value->>'table' = 'shift_settlements' and not coalesce((value->>'exists')::boolean, false) loop
    d := c->'after';
    if d = 'null'::jsonb then continue; end if;
    if d->>'status' <> 'closed' or jsonb_typeof(d->'ticketIds') is distinct from 'array' or jsonb_array_length(d->'ticketIds') = 0 then
      raise exception 'erp_invalid_distribution_close';
    end if;
    if (select count(*) <> count(distinct value) from jsonb_array_elements(d->'ticketIds')) then
      raise exception 'erp_duplicate_shift_ticket';
    end if;

    goods := 0; profit := 0; cb := 0; rf := 0; trust_amount := 0; expenses := 0; used_cb := 0; used_rf := 0; used_trust := 0;
    expected_wallets := '{}'::jsonb;
    expected_lines := '{}'::jsonb;
    prepaid_wallets := '{}'::jsonb;
    claimed_kv_ids := '{}'::text[];

    select coalesce(
      (select value from public.system_kv where key in (kv_key_prefix || 'cashback', kv_key_prefix || 'nzm_jkr_cashback') limit 1),
      '[]'::jsonb
    ) into kv_before;

    for s in select value#>>'{}' id from jsonb_array_elements(d->'ticketIds') loop
      select data into ticket from public.tickets where id = s.id and coalesce(data->>'_erpTestScope', '') = scope;
      select x->'after' into updated from jsonb_array_elements(p_changes) x where x->>'table' = 'tickets' and x->>'id' = s.id;
      if ticket is null or ticket->>'status' <> 'completed' or ticket->>'shiftSettlementId' is not null or updated->>'shiftSettlementId' is distinct from d->>'id' then
        raise exception using errcode = 'PT409', message = 'erp_shift_ticket_already_closed';
      end if;
      ratio := case when coalesce((ticket->>'receivedAmount')::numeric, (ticket->>'requiredAmount')::numeric, 0) > 0 then greatest(0, least(1, 1 - coalesce((ticket#>>'{refundDetails,amount}')::numeric, 0) / coalesce((ticket->>'receivedAmount')::numeric, (ticket->>'requiredAmount')::numeric))) else 1 end;
      select count(*) = 1 into unique_ticket_number
      from public.tickets t
      where coalesce(t.data->>'department', '') <> 'dealers'
        and t.data->>'ticketNumber' = nullif(ticket->>'ticketNumber', '')
        and coalesce(t.data->>'_erpTestScope', '') = scope;

      select coalesce(sum((data->'profitTicketAllocations'->>s.id)::numeric), 0) into previous_paid
      from public.store_wallet_transactions
      where data->>'walletId' = 'w_profits'
        and data->>'type' in ('withdrawal', 'transfer_out')
        and nullif(data->>'reclassifiedToTreasuryAt', '') is null
        and coalesce(data->>'_erpTestScope', '') = scope;
      goods := goods + round(coalesce((ticket->>'totalCostAmount')::numeric, 0) * ratio, 2);
      profit := profit + round(coalesce((ticket->>'netProfit')::numeric, (ticket->>'totalProfitMargin')::numeric, 0) * ratio, 2) - previous_paid;
      cb := cb + round(coalesce((ticket->>'cashbackEarned')::numeric, (ticket#>>'{pricingSnapshot,cashbackAmountEGP}')::numeric, 0) * ratio, 2);
      rf := rf + round(coalesce((ticket->>'referralCommissionEarned')::numeric, (ticket#>>'{pricingSnapshot,referralAmountEGP}')::numeric, 0) * ratio, 2);
      expenses := expenses + round(coalesce((ticket->>'fixedCostAmount')::numeric, (ticket#>>'{pricingSnapshot,fixedCostEGP}')::numeric, 0) * ratio, 2);
      trust_amount := trust_amount + round(coalesce((ticket->>'overpaymentAmount')::numeric, 0) * ratio, 2);

      t_full_cb := round(coalesce((ticket->>'cashbackUsed')::numeric, 0), 2);
      t_full_rf := round(coalesce((ticket->>'referralBalanceUsed')::numeric, 0), 2);
      t_full_trust := round(coalesce((ticket->>'accountBalanceUsed')::numeric, 0), 2);
      t_used_cb := round(t_full_cb * ratio, 2);
      t_used_rf := round(t_full_rf * ratio, 2);
      t_used_trust := round(t_full_trust * ratio, 2);

      if t_used_trust > 0 and not (
        coalesce((ticket->>'creditDeducted')::boolean, false)
        or (
          ticket->>'creditDeducted' is distinct from 'false'
          and not (coalesce((ticket->>'isReservation')::boolean, false) or coalesce(ticket->>'operationMode', '') = 'reservation')
        )
      ) then
        raise exception 'erp_shift_undeducted_trust_usage';
      end if;

      if t_used_cb > 0 or t_used_rf > 0 or t_used_trust > 0 then
        cid := ticket->>'customerId';
        if nullif(btrim(coalesce(cid, '')), '') is null or cid <> btrim(cid) then
          if t_used_trust > 0 then
            raise exception 'erp_shift_trust_customer_id_required';
          else
            raise exception 'erp_shift_credit_customer_id_required';
          end if;
        end if;
        if not exists(
          select 1 from public.customers cu
          where cu.id = cid
            and coalesce(cu.data->>'_erpTestScope', '') = scope
        ) then
          if t_used_trust > 0 then
            raise exception 'erp_shift_trust_customer_missing';
          else
            raise exception 'erp_shift_credit_customer_missing';
          end if;
        end if;

        for src_wtype, src_used, src_full, src_err in
          select * from (values
            ('cashback', t_used_cb, t_full_cb, 'erp_shift_credit_ledger_missing'),
            ('referral', t_used_rf, t_full_rf, 'erp_shift_credit_ledger_missing'),
            ('account_balance', t_used_trust, t_full_trust, 'erp_shift_undeducted_trust_usage')
          ) as cs(wtype, used_amt, full_amt, err_code)
          where cs.used_amt > 0
        loop
          select count(*) into by_id_cnt
          from jsonb_array_elements(kv_before) row_it
          where not coalesce((row_it->>'fraudExcluded')::boolean, false)
            and row_it->>'walletType' = src_wtype
            and row_it->>'type' = 'redeemed'
            and row_it->>'ticketId' = ticket->>'id';

          if by_id_cnt > 0 then
            matched_kv_sum := 0;
            for kv_row in
              select row_it from jsonb_array_elements(kv_before) row_it
              where not coalesce((row_it->>'fraudExcluded')::boolean, false)
                and row_it->>'walletType' = src_wtype
                and row_it->>'type' = 'redeemed'
                and row_it->>'ticketId' = ticket->>'id'
            loop
              if kv_row->>'customerId' is distinct from cid then
                raise exception '%', src_err;
              end if;
              if nullif(btrim(coalesce(kv_row->>'id', '')), '') is null or (kv_row->>'id') = any(claimed_kv_ids) then
                raise exception 'erp_shift_credit_ledger_reused';
              end if;
              claimed_kv_ids := array_append(claimed_kv_ids, kv_row->>'id');
              matched_kv_sum := matched_kv_sum + abs(coalesce((kv_row->>'amount')::numeric, 0));
            end loop;
            if round(matched_kv_sum - src_full, 2) <> 0 then
              raise exception '%', src_err;
            end if;
          else
            select count(*) into untagged_cnt
            from jsonb_array_elements(kv_before) row_it
            where not coalesce((row_it->>'fraudExcluded')::boolean, false)
              and nullif(row_it->>'ticketId', '') is null
              and row_it->>'walletType' = src_wtype
              and row_it->>'type' = 'redeemed'
              and nullif(ticket->>'ticketNumber', '') is not null
              and row_it->>'orderNumber' = ticket->>'ticketNumber';

            if untagged_cnt > 0 and not unique_ticket_number then
              raise exception 'erp_shift_credit_ambiguous_legacy';
            end if;
            if untagged_cnt = 0 then
              raise exception '%', src_err;
            end if;

            matched_kv_sum := 0;
            for kv_row in
              select row_it from jsonb_array_elements(kv_before) row_it
              where not coalesce((row_it->>'fraudExcluded')::boolean, false)
                and nullif(row_it->>'ticketId', '') is null
                and row_it->>'walletType' = src_wtype
                and row_it->>'type' = 'redeemed'
                and row_it->>'orderNumber' = ticket->>'ticketNumber'
            loop
              if kv_row->>'customerId' is distinct from cid then
                raise exception '%', src_err;
              end if;
              if nullif(btrim(coalesce(kv_row->>'id', '')), '') is null or (kv_row->>'id') = any(claimed_kv_ids) then
                raise exception 'erp_shift_credit_ledger_reused';
              end if;
              claimed_kv_ids := array_append(claimed_kv_ids, kv_row->>'id');
              matched_kv_sum := matched_kv_sum + abs(coalesce((kv_row->>'amount')::numeric, 0));
            end loop;
            if round(matched_kv_sum - src_full, 2) <> 0 then
              raise exception '%', src_err;
            end if;
          end if;
        end loop;
      end if;

      used_cb := used_cb + t_used_cb;
      used_rf := used_rf + t_used_rf;
      used_trust := used_trust + t_used_trust;

      expected_cash := round(coalesce((ticket->>'receivedAmount')::numeric, (ticket->>'requiredAmount')::numeric, 0) * ratio, 2);
      if expected_cash > 0 then
        wid := ticket->>'paymentWalletId';
        if nullif(wid, '') is null then
          select id into wid from public.store_wallets
          where data->>'type' = 'operating'
            and not coalesce((data->>'isSystemWallet')::boolean, false)
            and data->>'name' = ticket->>'paymentWallet'
            and coalesce(data->>'_erpTestScope', '') = scope
          limit 1;
        end if;
        select data into prior from public.store_wallets where id = wid and coalesce(data->>'_erpTestScope', '') = scope;
        if prior is null or prior->>'type' <> 'operating' or coalesce((prior->>'isSystemWallet')::boolean, false) then
          raise exception 'erp_distribution_wallet_missing';
        end if;
        if prior->>'currency' <> 'EGP' then
          raise exception 'erp_distribution_currency_mismatch';
        end if;

        wallet_lines := coalesce(nullif(prior->'numbers', 'null'::jsonb), '[]'::jsonb);

        receipt_sum := 0;
        line_id := null;
        ticket_line_nets := '{}'::jsonb;
        for receipt in
          select tx.data from public.store_wallet_transactions tx
          where coalesce(tx.data->>'_erpTestScope', '') = scope
            and tx.data->>'walletId' = wid
            and tx.data->>'currency' = 'EGP'
            and (
              tx.data->>'type' = 'deposit'
              or (
                tx.data->>'type' = 'withdrawal'
                and tx.data->>'sourceType' = 'ticket'
                and nullif(tx.data->>'sourceTicketId', '') = s.id
                and tx.data->>'receiptAdjustmentType' = 'ticket_receipt_correction'
                and nullif(tx.data->>'receiptAdjustmentRef', '') is not null
              )
            )
            and (nullif(tx.data->>'sourceType', '') is null or tx.data->>'sourceType' = 'ticket')
            and case when nullif(tx.data->>'sourceTicketId', '') is not null
                     then tx.data->>'sourceTicketId' = s.id
                     else unique_ticket_number and
                       coalesce(nullif(tx.data->>'sourceTicketNumber', ''), tx.data->>'referenceNumber') = ticket->>'ticketNumber'
                end
        loop
          signed_receipt := case
            when receipt.data->>'type' = 'withdrawal' then -coalesce(abs((receipt.data->>'amount')::numeric), 0)
            else coalesce(abs((receipt.data->>'amount')::numeric), 0)
          end;
          receipt_sum := receipt_sum + signed_receipt;
          if jsonb_array_length(wallet_lines) > 0 then
            select count(*), min(value->>'id') into candidate_count, candidate_id
            from jsonb_array_elements(wallet_lines)
            where (nullif(receipt.data->>'walletNumberId', '') is null or value->>'id' = receipt.data->>'walletNumberId')
              and (nullif(receipt.data->>'receivingPhoneNumber', '') is null or value->>'phoneNumber' = receipt.data->>'receivingPhoneNumber');
            if candidate_count <> 1 or nullif(candidate_id, '') is null then
              raise exception 'erp_distribution_receipt_line_mismatch';
            end if;
            ticket_line_nets := ticket_line_nets || jsonb_build_object(
              candidate_id,
              round(coalesce((ticket_line_nets->>candidate_id)::numeric, 0) + signed_receipt, 2)
            );
          elsif nullif(ticket->>'paymentWalletNumberId', '') is not null or nullif(receipt.data->>'walletNumberId', '') is not null then
            raise exception 'erp_distribution_receipt_line_mismatch';
          end if;
        end loop;

        receipt_sum := round(receipt_sum, 2);
        if receipt_sum <= 0 or receipt_sum < expected_cash or (ratio = 1 and receipt_sum <> expected_cash) then
          raise exception 'erp_distribution_receipt_mismatch';
        end if;
        if jsonb_array_length(wallet_lines) > 0 then
          if exists(select 1 from jsonb_each_text(ticket_line_nets) where value::numeric < 0) then
            raise exception 'erp_distribution_receipt_line_mismatch';
          end if;
          select count(*), min(key), coalesce(sum(value::numeric), 0)
          into pos_line_count, line_id, pos_line_sum
          from jsonb_each_text(ticket_line_nets)
          where value::numeric > 0;
          if pos_line_count <> 1 or nullif(line_id, '') is null or round(pos_line_sum, 2) <> receipt_sum then
            raise exception 'erp_distribution_receipt_line_mismatch';
          end if;
          select value into line from jsonb_array_elements(wallet_lines) where value->>'id' = line_id;
          if line is null
            or (nullif(ticket->>'paymentWalletNumberId', '') is not null and ticket->>'paymentWalletNumberId' <> line_id)
            or (nullif(ticket->>'paymentReceivedPhone', '') is not null and ticket->>'paymentReceivedPhone' is distinct from line->>'phoneNumber') then
            raise exception 'erp_distribution_receipt_line_mismatch';
          end if;
        end if;
        if line_id is not null then
          expected_lines := expected_lines || jsonb_build_object(wid,
            coalesce(expected_lines->wid, '{}'::jsonb) || jsonb_build_object(line_id,
              round(coalesce((expected_lines->wid->>line_id)::numeric, 0) + expected_cash, 2)));
        end if;

        expected_wallets := expected_wallets || jsonb_build_object(wid, round(coalesce((expected_wallets->>wid)::numeric, 0) + expected_cash, 2));
      end if;
    end loop;

    -- Attribute prior direct profit withdrawals from matched operating wallets
    for s in
      select data from public.store_wallet_transactions
      where data->>'walletId' = 'w_profits'
        and data->>'type' in ('withdrawal', 'transfer_out')
        and nullif(data->>'reclassifiedToTreasuryAt', '') is null
        and coalesce(data->>'_erpTestScope', '') = scope
        and data->'profitTicketAllocations' is not null
        and data->'cashSourceAllocations' is not null
    loop
      select coalesce(sum(value::numeric), 0) into total_alloc from jsonb_each_text(s.data->'profitTicketAllocations');
      select coalesce(sum(value::numeric), 0) into matched_alloc
      from jsonb_each_text(s.data->'profitTicketAllocations')
      where key in (select value#>>'{}' from jsonb_array_elements(d->'ticketIds'));
      if matched_alloc > 0 and total_alloc > 0 then
        share_ratio := matched_alloc / total_alloc;
        for wid, outgoing in select key, value::numeric from jsonb_each_text(s.data->'cashSourceAllocations') loop
          if expected_wallets ? wid then
            prepaid_wallets := prepaid_wallets || jsonb_build_object(wid, round(coalesce((prepaid_wallets->>wid)::numeric, 0) + round(outgoing * share_ratio, 2), 2));
          end if;
        end loop;
      end if;
    end loop;

    expected := jsonb_build_object('goods', goods, 'profits', greatest(profit, 0), 'cashback', cb, 'referrals', rf, 'trust', trust_amount, 'operating_expenses', expenses);
    if d->'distribution' is distinct from expected then
      raise exception 'erp_distribution_amounts_mismatch';
    end if;
    sources := '{}'::jsonb;
    ref := 'DIST-' || (d->>'id');
    if d->>'distributionReference' is distinct from ref then
      raise exception 'erp_distribution_reference_mismatch';
    end if;

    -- Only matched operating wallets enter sources & get zeroed; unrelated operating wallets stay untouched
    for s in select key id, value::numeric gross_expected from jsonb_each_text(expected_wallets) loop
      outgoing := round(s.gross_expected - coalesce((prepaid_wallets->>s.id)::numeric, 0), 2);
      select data into prior from public.store_wallets where id = s.id and coalesce(data->>'_erpTestScope', '') = scope;
      before_balance := coalesce((prior->>'balance')::numeric, 0);
      if round(before_balance - outgoing, 2) <> 0 then
        raise exception 'erp_distribution_opening_mismatch';
      end if;
      wallet_lines := coalesce(nullif(prior->'numbers', 'null'::jsonb), '[]'::jsonb);
      if jsonb_array_length(wallet_lines) > 0 and exists (
        select 1 from jsonb_array_elements(wallet_lines)
        having count(*) <> count(distinct value->>'id')
          or round(sum(coalesce((value->>'currentBalance')::numeric, 0)), 2) <> round(before_balance, 2)
      ) then
        raise exception 'erp_distribution_opening_line_mismatch';
      end if;
      previous_paid := coalesce((prepaid_wallets->>s.id)::numeric, 0);
      if previous_paid <> 0 and jsonb_array_length(wallet_lines) > 1 then
        raise exception 'erp_distribution_prepaid_line_ambiguous';
      end if;
      for line in select value from jsonb_array_elements(wallet_lines) loop
        received := round(coalesce((expected_lines->s.id->>(line->>'id'))::numeric, 0) - previous_paid, 2);
        if received < 0 or round(coalesce((line->>'currentBalance')::numeric, 0), 2) <> received then
          raise exception 'erp_distribution_opening_line_mismatch';
        end if;
      end loop;
      if outgoing > 0 then
        sources := sources || jsonb_build_object(s.id, outgoing);
        select x->'after' into updated from jsonb_array_elements(p_changes) x where x->>'table' = 'store_wallets' and x->>'id' = s.id;
        if updated is null or coalesce((updated->>'balance')::numeric, -1) <> 0 or exists(select 1 from jsonb_array_elements(coalesce(updated->'numbers', '[]')) n where coalesce((n->>'currentBalance')::numeric, 0) <> 0) then
          raise exception 'erp_reception_not_zero';
        end if;
      end if;
    end loop;

    -- Other-ticket reserved balances (excluding tickets in this settlement)
    select
      coalesce(sum(round(coalesce((data->>'cashbackUsed')::numeric, 0) *
        case when coalesce((data->>'receivedAmount')::numeric, (data->>'requiredAmount')::numeric, 0) > 0
             then greatest(0, least(1, 1 - coalesce((data#>>'{refundDetails,amount}')::numeric, 0) / coalesce((data->>'receivedAmount')::numeric, (data->>'requiredAmount')::numeric)))
             else 1 end, 2)), 0),
      coalesce(sum(round(coalesce((data->>'referralBalanceUsed')::numeric, 0) *
        case when coalesce((data->>'receivedAmount')::numeric, (data->>'requiredAmount')::numeric, 0) > 0
             then greatest(0, least(1, 1 - coalesce((data#>>'{refundDetails,amount}')::numeric, 0) / coalesce((data->>'receivedAmount')::numeric, (data->>'requiredAmount')::numeric)))
             else 1 end, 2)), 0),
      coalesce(sum(
        case when coalesce((data->>'creditDeducted')::boolean, false)
                  or (data->>'creditDeducted' is distinct from 'false'
                      and not (coalesce((data->>'isReservation')::boolean, false) or coalesce(data->>'operationMode', '') = 'reservation'))
             then round(coalesce((data->>'accountBalanceUsed')::numeric, 0) *
               case when coalesce((data->>'receivedAmount')::numeric, (data->>'requiredAmount')::numeric, 0) > 0
                    then greatest(0, least(1, 1 - coalesce((data#>>'{refundDetails,amount}')::numeric, 0) / coalesce((data->>'receivedAmount')::numeric, (data->>'requiredAmount')::numeric)))
                    else 1 end, 2)
             else 0 end), 0)
    into other_res_cb, other_res_rf, other_res_trust
    from public.tickets
    where coalesce(data->>'department', '') <> 'dealers'
      and data->>'shiftSettlementId' is null
      and coalesce(data->>'status', '') not in ('canceled', 'refunded', 'fraud')
      and coalesce(data->>'_erpTestScope', '') = scope
      and id not in (select value#>>'{}' from jsonb_array_elements(d->'ticketIds'));

    for k in select unnest(array['profits', 'cashback', 'referrals', 'trust', 'operating_expenses']) loop
      outgoing := case k when 'profits' then greatest(-profit, 0) when 'cashback' then used_cb when 'referrals' then used_rf when 'trust' then used_trust else 0 end;
      incoming := (expected->>k)::numeric;
      select x->'after' into updated from jsonb_array_elements(p_changes) x where x->>'table' = 'store_wallets' and x#>>'{after,type}' = 'treasury' and x#>>'{after,treasuryKind}' = k;
      if updated is null then
        select data into updated from public.store_wallets where data->>'type' = 'treasury' and data->>'treasuryKind' = k and coalesce(data->>'_erpTestScope', '') = scope;
      end if;
      if updated is null then raise exception 'erp_treasury_missing'; end if;
      wid := updated->>'id';
      select data into prior from public.store_wallets where id = wid and coalesce(data->>'_erpTestScope', '') = scope;
      if prior is null then raise exception 'erp_treasury_missing'; end if;
      before_balance := coalesce((prior->>'balance')::numeric, 0);
      if before_balance < outgoing or round((updated->>'balance')::numeric - (before_balance - outgoing + incoming), 2) <> 0 then
        raise exception 'erp_treasury_allocation_balance_mismatch';
      end if;
      if k in ('cashback', 'referrals', 'trust') then
        res_amt := case k when 'cashback' then other_res_cb when 'referrals' then other_res_rf else other_res_trust end;
        if (outgoing > 0 or res_amt > 0) and round(before_balance - outgoing, 2) < res_amt then
          raise exception 'erp_treasury_reserved_balance_breach';
        end if;
      end if;
      if outgoing > 0 then sources := sources || jsonb_build_object(wid, outgoing); end if;
      if incoming > 0 and not exists(select 1 from jsonb_array_elements(p_changes) x where x->>'table' = 'store_wallet_transactions' and not coalesce((x->>'exists')::boolean, false) and x#>>'{after,walletId}' = wid and x#>>'{after,type}' = 'deposit' and (x#>>'{after,amount}')::numeric = incoming and x#>>'{after,referenceNumber}' = ref || ':in:' || wid) then
        raise exception 'erp_distribution_deposit_ledger_missing';
      end if;
    end loop;

    if d->'distributionSources' is distinct from sources then raise exception 'erp_distribution_sources_mismatch'; end if;
    select coalesce(sum(value::numeric), 0) into total_sources from jsonb_each_text(sources);
    select coalesce(sum(value::numeric), 0) into total_dest from jsonb_each_text(expected);
    if total_sources <> total_dest or (d->>'totalTransferredEGP')::numeric <> total_dest then raise exception 'erp_distribution_totals_mismatch'; end if;
    for s in select key id, value::numeric amount from jsonb_each_text(sources) loop
      if not exists(select 1 from jsonb_array_elements(p_changes) x where x->>'table' = 'store_wallet_transactions' and not coalesce((x->>'exists')::boolean, false) and x#>>'{after,walletId}' = s.id and x#>>'{after,type}' = 'withdrawal' and (x#>>'{after,amount}')::numeric = s.amount and x#>>'{after,referenceNumber}' = ref || ':out:' || s.id) then
        raise exception 'erp_distribution_withdrawal_ledger_missing';
      end if;
    end loop;
    if goods > 0 and not exists(select 1 from jsonb_array_elements(p_changes) x where x->>'table' = 'safe_transactions' and not coalesce((x->>'exists')::boolean, false) and x#>>'{after,referenceId}' = ref and x#>>'{after,type}' = 'cash_in' and x#>>'{after,category}' = 'shift_distribution' and x#>>'{after,currency}' = 'EGP' and (x#>>'{after,amount}')::numeric = goods) then
      raise exception 'erp_goods_vault_leg_missing';
    end if;
  end loop;

  -- Manual movement between a funded treasury and main vault, enforcing reserved balance.
  for c in select value from jsonb_array_elements(p_changes) where value->>'table' = 'safe_transactions' and value#>>'{after,category}' = 'treasury_transfer' and not coalesce((value->>'exists')::boolean, false) loop
    d := c->'after';
    ref := d->>'referenceId';
    incoming := (d->>'amount')::numeric;
    if d->>'type' <> 'cash_in' or incoming <= 0 then raise exception 'erp_invalid_treasury_transfer'; end if;
    select x->'after' into updated from jsonb_array_elements(p_changes) x where x->>'table' = 'store_wallet_transactions' and x#>>'{after,type}' = 'withdrawal' and x#>>'{after,referenceNumber}' = ref || ':' || (x#>>'{after,walletId}') and (x#>>'{after,amount}')::numeric = incoming;
    wid := updated->>'walletId';
    select data into prior from public.store_wallets where id = wid and coalesce(data->>'_erpTestScope', '') = scope;
    if prior is null or prior->>'type' <> 'treasury' then raise exception 'erp_treasury_transfer_source_missing'; end if;
    before_balance := coalesce((prior->>'balance')::numeric, 0);
    if prior->>'treasuryKind' in ('cashback', 'referrals', 'trust') then
      res_amt := case prior->>'treasuryKind' when 'cashback' then reserved_cb when 'referrals' then reserved_rf else reserved_trust end;
      if round(before_balance - res_amt, 2) < incoming then
        raise exception 'erp_treasury_reserved_balance_breach';
      end if;
    end if;
    select x->'after' into updated from jsonb_array_elements(p_changes) x where x->>'table' = 'store_wallets' and x->>'id' = wid;
    if updated is null or round(before_balance - (updated->>'balance')::numeric - incoming, 2) <> 0 or (updated->>'balance')::numeric < 0 then
      raise exception 'erp_treasury_transfer_not_debited';
    end if;
    if prior->>'treasuryKind' = 'profits' and not exists(select 1 from jsonb_array_elements(p_changes) x where x->>'table' = 'store_wallet_transactions' and x#>>'{after,walletId}' = 'w_profits' and x#>>'{after,referenceNumber}' = ref and (x#>>'{after,amount}')::numeric = incoming and x#>>'{after,type}' = 'withdrawal') then
      raise exception 'erp_profit_treasury_release_missing';
    end if;
  end loop;

  -- Customer balance withdrawals: enforce customer eligibility, customer ledger entitlement & debit,
  -- treasury funding minus reserved, mapped source treasuries, and no direct safe_transactions cash_out.
  for c in select value from jsonb_array_elements(p_changes)
           where value->>'table' = 'balance_withdrawals'
             and not coalesce((value->>'exists')::boolean, false)
             and value->'after' <> 'null'::jsonb
             and value#>>'{after,status}' = 'completed' loop
    d := c->'after';
    wd_id := d->>'id';
    if coalesce(d->>'partyType', '') <> 'customer' then
      raise exception 'erp_withdrawal_party_type_invalid';
    end if;
    if nullif(btrim(coalesce(d->>'partyId', '')), '') is null then
      raise exception 'erp_withdrawal_customer_ineligible';
    end if;
    if exists(
      select 1 from jsonb_array_elements(p_changes) x
      where x->>'table' = 'safe_transactions'
        and x#>>'{after,type}' = 'cash_out'
        and x#>>'{after,referenceId}' = wd_id
    ) then
      raise exception 'erp_withdrawal_must_not_debit_main_vault';
    end if;

    select data into cust_before from public.customers
    where id = d->>'partyId'
      and coalesce(data->>'_erpTestScope', '') = scope
    limit 1;
    if cust_before is null or coalesce((cust_before->>'isFrozen')::boolean, false) or coalesce(cust_before->>'status', '') = 'suspended' then
      raise exception 'erp_withdrawal_customer_ineligible';
    end if;
    if btrim(coalesce(d->>'partyPhone', '')) is distinct from btrim(coalesce(cust_before->>'phone', '')) then
      raise exception 'erp_withdrawal_identity_mismatch';
    end if;
    select coalesce(
      (select x->'after' from jsonb_array_elements(p_changes) x where x->>'table' = 'customers' and x->>'id' = cust_before->>'id' limit 1),
      cust_before
    ) into cust_after;

    if jsonb_typeof(d->'items') is distinct from 'array' or jsonb_array_length(d->'items') = 0 then
      raise exception 'erp_withdrawal_items_required';
    end if;

    select coalesce(
      (select value from public.system_kv where key in (kv_key_prefix || 'cashback', kv_key_prefix || 'nzm_jkr_cashback') limit 1),
      '[]'::jsonb
    ) into kv_before;

    item_sum := 0; wd_cb := 0; wd_rf := 0; wd_trust := 0;
    for it in select value from jsonb_array_elements(d->'items') loop
      req_amt := coalesce((it->>'amount')::numeric, 0);
      if req_amt <= 0 then raise exception 'erp_withdrawal_invalid_amount'; end if;
      expected_tid := case it->>'walletType'
        when 'cashback' then 'treasury_cashback'
        when 'referral' then 'treasury_referrals'
        when 'main' then 'treasury_trust'
        else null end;
      if expected_tid is null or it->>'sourceTreasuryId' is distinct from expected_tid then
        raise exception 'erp_withdrawal_treasury_mapping_mismatch';
      end if;

      if not exists(
        select 1 from jsonb_array_elements(p_changes) x
        where x->>'table' = 'store_wallet_transactions'
          and not coalesce((x->>'exists')::boolean, false)
          and x#>>'{after,walletId}' = expected_tid
          and x#>>'{after,type}' = 'withdrawal'
          and (x#>>'{after,amount}')::numeric = req_amt
          and x#>>'{after,referenceNumber}' = wd_id || ':out:' || expected_tid || ':' || (it->>'id')
      ) then
        raise exception 'erp_withdrawal_treasury_ledger_missing';
      end if;

      if it->>'walletType' in ('cashback', 'referral') then
        if not exists(
          select 1 from jsonb_array_elements(p_changes) x
          where x->>'table' = 'system_kv'
            and regexp_replace(x->>'id', '^nzm_jkr_', '') = 'cashback'
            and exists(
              select 1 from jsonb_array_elements(coalesce(x->'after', '[]'::jsonb)) row_it
              where row_it->>'customerId' = cust_before->>'id'
                and row_it->>'walletType' = it->>'walletType'
                and row_it->>'type' = 'redeemed'
                and (nullif(it->>'customerTransactionId', '') is null or row_it->>'id' = it->>'customerTransactionId')
                and row_it->>'orderNumber' = wd_id
                and round(abs((row_it->>'amount')::numeric) - req_amt, 2) = 0
            )
        ) then
          raise exception 'erp_withdrawal_customer_ledger_missing';
        end if;
      else
        if not exists(
          select 1 from jsonb_array_elements(p_changes) x
          where x->>'table' = 'system_kv'
            and regexp_replace(x->>'id', '^nzm_jkr_', '') = 'cust_tx'
            and exists(
              select 1 from jsonb_array_elements(coalesce(x->'after', '[]'::jsonb)) row_it
              where row_it->>'customerId' = cust_before->>'id'
                and row_it->>'type' = 'withdrawal'
                and (nullif(it->>'customerTransactionId', '') is null or row_it->>'id' = it->>'customerTransactionId')
                and row_it->>'referenceId' = wd_id
                and round(abs((row_it->>'amount')::numeric) - req_amt, 2) = 0
            )
        ) then
          raise exception 'erp_withdrawal_customer_ledger_missing';
        end if;
      end if;

      item_sum := item_sum + req_amt;
      if it->>'walletType' = 'cashback' then wd_cb := wd_cb + req_amt;
      elsif it->>'walletType' = 'referral' then wd_rf := wd_rf + req_amt;
      else wd_trust := wd_trust + req_amt;
      end if;
    end loop;

    if round(item_sum - coalesce((d->>'totalAmount')::numeric, -1), 2) <> 0 then
      raise exception 'erp_withdrawal_total_mismatch';
    end if;

    -- Verify customer pre-withdrawal entitlement & post-withdrawal profile balances
    if wd_cb > 0 then
      select coalesce(sum(
        case when coalesce((row_it->>'fraudExcluded')::boolean, false) then 0
             when row_it->>'type' = 'adjustment' then coalesce((row_it->>'amount')::numeric, 0)
             when row_it->>'type' in ('earned', 'credit', 'bonus', 'commission') then abs(coalesce((row_it->>'amount')::numeric, 0))
             else -abs(coalesce((row_it->>'amount')::numeric, 0)) end
      ), 0) into entitlement_before
      from jsonb_array_elements(kv_before) row_it
      where row_it->>'customerId' = cust_before->>'id' and row_it->>'walletType' = 'cashback';
      if round(entitlement_before, 2) < wd_cb or round(coalesce((cust_before->>'cashbackBalance')::numeric, 0), 2) < wd_cb then
        raise exception 'erp_withdrawal_customer_insufficient_balance';
      end if;
      if round(coalesce((cust_after->>'cashbackBalance')::numeric, -1) - (coalesce((cust_before->>'cashbackBalance')::numeric, 0) - wd_cb), 2) <> 0 then
        raise exception 'erp_withdrawal_customer_profile_mismatch';
      end if;
    end if;

    if wd_rf > 0 then
      select coalesce(sum(
        case when coalesce((row_it->>'fraudExcluded')::boolean, false) then 0
             when row_it->>'type' = 'adjustment' then coalesce((row_it->>'amount')::numeric, 0)
             when row_it->>'type' in ('earned', 'credit', 'bonus', 'commission') then abs(coalesce((row_it->>'amount')::numeric, 0))
             else -abs(coalesce((row_it->>'amount')::numeric, 0)) end
      ), 0) into entitlement_before
      from jsonb_array_elements(kv_before) row_it
      where row_it->>'customerId' = cust_before->>'id' and row_it->>'walletType' = 'referral';
      if round(entitlement_before, 2) < wd_rf or round(coalesce((cust_before->>'referralWalletBalance')::numeric, 0), 2) < wd_rf then
        raise exception 'erp_withdrawal_customer_insufficient_balance';
      end if;
      if round(coalesce((cust_after->>'referralWalletBalance')::numeric, -1) - (coalesce((cust_before->>'referralWalletBalance')::numeric, 0) - wd_rf), 2) <> 0 then
        raise exception 'erp_withdrawal_customer_profile_mismatch';
      end if;
    end if;

    if wd_trust > 0 then
      entitlement_before := round(coalesce((cust_before->>'accountBalance')::numeric, (cust_before->>'balance')::numeric, 0), 2);
      if entitlement_before < wd_trust then
        raise exception 'erp_withdrawal_customer_insufficient_balance';
      end if;
      if round(coalesce((cust_after->>'accountBalance')::numeric, (cust_after->>'balance')::numeric, -1) - (entitlement_before - wd_trust), 2) <> 0 then
        raise exception 'erp_withdrawal_customer_profile_mismatch';
      end if;
    end if;

    -- Verify mapped treasuries have enough unreserved balance and were debited cleanly
    for wid, req_amt, res_amt in
      select * from (values
        ('treasury_cashback', wd_cb, reserved_cb),
        ('treasury_referrals', wd_rf, reserved_rf),
        ('treasury_trust', wd_trust, reserved_trust)
      ) as v(t_id, req, res)
    loop
      if req_amt > 0 then
        select data into prior from public.store_wallets where id = wid and coalesce(data->>'_erpTestScope', '') = scope;
        select x->'after' into updated from jsonb_array_elements(p_changes) x where x->>'table' = 'store_wallets' and x->>'id' = wid;
        if prior is null or updated is null then raise exception 'erp_treasury_missing'; end if;
        before_balance := coalesce((prior->>'balance')::numeric, 0);
        after_balance := coalesce((updated->>'balance')::numeric, -1);
        if round(before_balance - res_amt, 2) < req_amt then
          raise exception 'erp_treasury_reserved_balance_breach';
        end if;
        if after_balance < 0 or round(after_balance - (before_balance - req_amt), 2) <> 0 then
          raise exception 'erp_withdrawal_treasury_balance_mismatch';
        end if;
      end if;
    end loop;
  end loop;

  -- Cancelled customer balance withdrawals: lock party/amount/items to original, restore mapped treasuries & customer ledger/profile.
  for c in select value from jsonb_array_elements(p_changes)
           where value->>'table' = 'balance_withdrawals'
             and coalesce((value->>'exists')::boolean, false)
             and value->'after' <> 'null'::jsonb
             and value#>>'{before,status}' = 'completed'
             and value#>>'{after,status}' = 'cancelled' loop
    prior := c->'before';
    d := c->'after';
    wd_id := d->>'id';

    if coalesce(prior->>'partyType', '') <> 'customer' or d->>'partyType' is distinct from prior->>'partyType' then
      raise exception 'erp_withdrawal_party_type_invalid';
    end if;

    if d->>'partyId' is distinct from prior->>'partyId'
       or d->>'partyPhone' is distinct from prior->>'partyPhone'
       or round(coalesce((d->>'totalAmount')::numeric, -1) - coalesce((prior->>'totalAmount')::numeric, -2), 2) <> 0
       or jsonb_array_length(coalesce(d->'items', '[]'::jsonb)) <> jsonb_array_length(coalesce(prior->'items', '[]'::jsonb)) then
      raise exception 'erp_withdrawal_reversal_item_mismatch';
    end if;

    for it in select value from jsonb_array_elements(coalesce(prior->'items', '[]'::jsonb)) loop
      select value into orig_it from jsonb_array_elements(coalesce(d->'items', '[]'::jsonb)) where value->>'id' = it->>'id';
      if orig_it is null
         or orig_it->>'walletType' is distinct from it->>'walletType'
         or orig_it->>'sourceTreasuryId' is distinct from it->>'sourceTreasuryId'
         or round(coalesce((orig_it->>'amount')::numeric, -1) - coalesce((it->>'amount')::numeric, -2), 2) <> 0 then
        raise exception 'erp_withdrawal_reversal_item_mismatch';
      end if;
    end loop;

    if nullif(btrim(coalesce(prior->>'partyId', '')), '') is null then
      raise exception 'erp_ambiguous_withdrawal_reversal';
    end if;
    select data into cust_before from public.customers
    where id = prior->>'partyId'
      and coalesce(data->>'_erpTestScope', '') = scope
    limit 1;
    if cust_before is null then
      raise exception 'erp_ambiguous_withdrawal_reversal';
    end if;
    select coalesce(
      (select x->'after' from jsonb_array_elements(p_changes) x where x->>'table' = 'customers' and x->>'id' = cust_before->>'id' limit 1),
      cust_before
    ) into cust_after;

    select coalesce(
      (select value from public.system_kv where key in (kv_key_prefix || 'cashback', kv_key_prefix || 'nzm_jkr_cashback') limit 1),
      '[]'::jsonb
    ) into kv_before;
    select coalesce(
      (select value from public.system_kv where key in (kv_key_prefix || 'cust_tx', kv_key_prefix || 'nzm_jkr_cust_tx') limit 1),
      '[]'::jsonb
    ) into cust_tx_before;

    if exists(
      select 1 from jsonb_array_elements(kv_before) row_it
      where row_it->>'type' = 'redeemed'
        and row_it->>'orderNumber' = wd_id
        and row_it->>'customerId' is distinct from cust_before->>'id'
    ) or exists(
      select 1 from jsonb_array_elements(cust_tx_before) row_it
      where row_it->>'type' = 'withdrawal'
        and row_it->>'referenceId' = wd_id
        and row_it->>'customerId' is distinct from cust_before->>'id'
    ) or exists(
      select 1 from jsonb_array_elements(coalesce(prior->'items', '[]'::jsonb)) p_it
      where nullif(p_it->>'customerTransactionId', '') is not null
        and (
          (p_it->>'walletType' = 'main' and exists(
            select 1 from jsonb_array_elements(cust_tx_before) row_it
            where row_it->>'id' = p_it->>'customerTransactionId'
              and row_it->>'customerId' is distinct from cust_before->>'id'
          ))
          or
          (p_it->>'walletType' in ('cashback', 'referral') and exists(
            select 1 from jsonb_array_elements(kv_before) row_it
            where row_it->>'id' = p_it->>'customerTransactionId'
              and row_it->>'customerId' is distinct from cust_before->>'id'
          ))
        )
    ) then
      raise exception 'erp_ambiguous_withdrawal_reversal';
    end if;

    select count(*), count(*) filter (where nullif(value->>'sourceTreasuryId', '') is not null)
      into total_items_cnt, with_treasury_cnt
      from jsonb_array_elements(coalesce(d->'items', '[]'::jsonb));

    if with_treasury_cnt > 0 and with_treasury_cnt < total_items_cnt then
      raise exception 'erp_ambiguous_withdrawal_reversal';
    end if;

    wd_cb := 0; wd_rf := 0; wd_trust := 0;
    for it in select value from jsonb_array_elements(d->'items') loop
      req_amt := coalesce((it->>'amount')::numeric, 0);
      if it->>'walletType' in ('cashback', 'referral') then
        if not exists(
          select 1 from jsonb_array_elements(p_changes) x
          where x->>'table' = 'system_kv'
            and regexp_replace(x->>'id', '^nzm_jkr_', '') = 'cashback'
            and exists(
              select 1 from jsonb_array_elements(coalesce(x->'after', '[]'::jsonb)) row_it
              where row_it->>'customerId' = cust_before->>'id'
                and row_it->>'walletType' = it->>'walletType'
                and row_it->>'type' = 'credit'
                and row_it->>'orderNumber' = wd_id || ':rev'
                and round(abs((row_it->>'amount')::numeric) - req_amt, 2) = 0
            )
        ) then
          raise exception 'erp_withdrawal_reversal_customer_ledger_missing';
        end if;
      else
        if not exists(
          select 1 from jsonb_array_elements(p_changes) x
          where x->>'table' = 'system_kv'
            and regexp_replace(x->>'id', '^nzm_jkr_', '') = 'cust_tx'
            and exists(
              select 1 from jsonb_array_elements(coalesce(x->'after', '[]'::jsonb)) row_it
              where row_it->>'customerId' = cust_before->>'id'
                and row_it->>'type' = 'refund'
                and row_it->>'referenceId' = wd_id || ':rev'
                and round(abs((row_it->>'amount')::numeric) - req_amt, 2) = 0
            )
        ) then
          raise exception 'erp_withdrawal_reversal_customer_ledger_missing';
        end if;
      end if;

      if it->>'walletType' = 'cashback' then wd_cb := wd_cb + req_amt;
      elsif it->>'walletType' = 'referral' then wd_rf := wd_rf + req_amt;
      else wd_trust := wd_trust + req_amt;
      end if;
    end loop;

    if wd_cb > 0 and round(coalesce((cust_after->>'cashbackBalance')::numeric, -1) - (coalesce((cust_before->>'cashbackBalance')::numeric, 0) + wd_cb), 2) <> 0 then
      raise exception 'erp_withdrawal_reversal_customer_profile_mismatch';
    end if;
    if wd_rf > 0 and round(coalesce((cust_after->>'referralWalletBalance')::numeric, -1) - (coalesce((cust_before->>'referralWalletBalance')::numeric, 0) + wd_rf), 2) <> 0 then
      raise exception 'erp_withdrawal_reversal_customer_profile_mismatch';
    end if;
    if wd_trust > 0 and round(coalesce((cust_after->>'accountBalance')::numeric, (cust_after->>'balance')::numeric, -1) - (coalesce((cust_before->>'accountBalance')::numeric, (cust_before->>'balance')::numeric, 0) + wd_trust), 2) <> 0 then
      raise exception 'erp_withdrawal_reversal_customer_profile_mismatch';
    end if;

    if with_treasury_cnt = 0 then
      select count(*) into orig_safe_cnt from public.safe_transactions st
      where st.data->>'type' = 'cash_out'
        and st.data->>'referenceId' = wd_id
        and st.data->>'category' = 'expense'
        and coalesce(st.data->>'_erpTestScope', '') = scope
        and round((st.data->>'amount')::numeric - coalesce((d->>'totalAmount')::numeric, 0), 2) = 0
        and not exists(
          select 1 from jsonb_array_elements(p_changes) x
          where x->>'table' = 'safe_transactions' and x->>'id' = st.id and not coalesce((x->>'exists')::boolean, false)
        );
      if orig_safe_cnt <> 1 then
        raise exception 'erp_ambiguous_legacy_withdrawal_reversal';
      end if;
      if not exists(
        select 1 from jsonb_array_elements(p_changes) x
        where x->>'table' = 'safe_transactions'
          and not coalesce((x->>'exists')::boolean, false)
          and x#>>'{after,type}' = 'cash_in'
          and x#>>'{after,referenceId}' = wd_id || ':rev:safe'
          and round((x#>>'{after,amount}')::numeric - coalesce((d->>'totalAmount')::numeric, 0), 2) = 0
      ) then
        raise exception 'erp_legacy_withdrawal_reversal_missing';
      end if;
    else
      for it in select value from jsonb_array_elements(d->'items') loop
        req_amt := coalesce((it->>'amount')::numeric, 0);
        expected_tid := it->>'sourceTreasuryId';
        if expected_tid not in ('treasury_cashback', 'treasury_referrals', 'treasury_trust') then
          raise exception 'erp_withdrawal_treasury_mapping_mismatch';
        end if;
        if not exists(
          select 1 from jsonb_array_elements(p_changes) x
          where x->>'table' = 'store_wallet_transactions'
            and not coalesce((x->>'exists')::boolean, false)
            and x#>>'{after,walletId}' = expected_tid
            and x#>>'{after,type}' = 'deposit'
            and (x#>>'{after,amount}')::numeric = req_amt
            and x#>>'{after,referenceNumber}' = wd_id || ':rev:' || expected_tid || ':' || (it->>'id')
        ) then
          raise exception 'erp_withdrawal_reversal_ledger_missing';
        end if;
      end loop;

      for wid, req_amt in
        select * from (values
          ('treasury_cashback', wd_cb),
          ('treasury_referrals', wd_rf),
          ('treasury_trust', wd_trust)
        ) as v(t_id, req)
      loop
        if req_amt > 0 then
          select data into prior from public.store_wallets where id = wid and coalesce(data->>'_erpTestScope', '') = scope;
          select x->'after' into updated from jsonb_array_elements(p_changes) x where x->>'table' = 'store_wallets' and x->>'id' = wid;
          if prior is null or updated is null then raise exception 'erp_treasury_missing'; end if;
          before_balance := coalesce((prior->>'balance')::numeric, 0);
          after_balance := coalesce((updated->>'balance')::numeric, -1);
          if round(after_balance - (before_balance + req_amt), 2) <> 0 then
            raise exception 'erp_withdrawal_reversal_treasury_mismatch';
          end if;
        end if;
      end loop;
    end if;
  end loop;
end
$$;

revoke all on function erp_private.validate_shift_distribution(jsonb, jsonb) from public, anon, authenticated;
notify pgrst, 'reload schema';
