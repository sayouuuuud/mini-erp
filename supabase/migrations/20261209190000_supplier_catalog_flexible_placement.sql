-- Allow supplier-managed products to live inside either existing ERP games/sections
-- or custom supplier-created games/sections (id LIKE 'supplier_%'), while strictly
-- protecting all manual (non-supplier) games and products from modification.
create or replace function public.erp_supplier_catalog_commit(p_expected jsonb, p_tree jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  key_name text;
  actual jsonb;
  row_exists boolean;
  previous_tree jsonb;
  old_manual_games jsonb;
  new_manual_games jsonb;
  allowed_keys text[] := array[
    'games_tree',
    'nzm_jkr_games_tree',
    'exchange_rate',
    'nzm_jkr_exchange_rate',
    'central_pricing_config_v3',
    'nzm_jkr_central_pricing_config_v3'
  ];
begin
  if jsonb_typeof(p_expected) is distinct from 'object'
     or not (p_expected ?& allowed_keys)
     or exists(select 1 from jsonb_object_keys(p_expected) k where not(k = any(allowed_keys)))
     or jsonb_typeof(p_tree) is distinct from 'array' then
    raise exception 'invalid_supplier_catalog_payload';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('ammar_erp_financial_commit', 0));

  foreach key_name in array allowed_keys loop
    select value into actual from public.system_kv where key = key_name for update;
    row_exists := found;
    if row_exists is distinct from coalesce((p_expected->key_name->>'exists')::boolean, false)
       or (row_exists and actual is distinct from p_expected->key_name->'value') then
      raise exception using errcode = 'PT409', message = 'supplier_catalog_conflict';
    end if;
  end loop;

  previous_tree := case
    when (p_expected->'nzm_jkr_games_tree'->>'exists')::boolean
      then p_expected->'nzm_jkr_games_tree'->'value'
    else coalesce(nullif(p_expected->'games_tree'->'value', 'null'::jsonb), '[]'::jsonb)
  end;

  -- Any newly added game must use the supplier_ ID prefix.
  if exists (
    select 1
    from jsonb_array_elements(p_tree) ng
    where coalesce(ng->>'id', '') not like 'supplier_%'
      and not exists (
        select 1 from jsonb_array_elements(previous_tree) og
        where og->>'id' = ng->>'id'
      )
  ) then
    raise exception 'unrelated_catalog_changes_denied';
  end if;

  -- Compare all non-supplier games with supplier-managed products and supplier_ sections stripped out.
  -- Manual games, manual sections (modulo productsCount), and manual products must remain identical.
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', item->>'id',
      'core', item - 'products' - 'sections',
      'sections', coalesce((
        select jsonb_agg((s - 'productsCount') order by sn)
        from jsonb_array_elements(coalesce(item->'sections', '[]'::jsonb)) with ordinality st(s, sn)
        where coalesce(s->>'id', '') not like 'supplier_%'
      ), '[]'::jsonb),
      'manual_products', coalesce((
        select jsonb_agg(p order by pn)
        from jsonb_array_elements(coalesce(item->'products', '[]'::jsonb)) with ordinality pt(p, pn)
        where nullif(coalesce(p->>'supplierCatalogId', ''), '') is null
      ), '[]'::jsonb)
    ) order by n
  ), '[]'::jsonb)
  into old_manual_games
  from jsonb_array_elements(previous_tree) with ordinality t(item, n)
  where coalesce(item->>'id', '') not like 'supplier_%';

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', item->>'id',
      'core', item - 'products' - 'sections',
      'sections', coalesce((
        select jsonb_agg((s - 'productsCount') order by sn)
        from jsonb_array_elements(coalesce(item->'sections', '[]'::jsonb)) with ordinality st(s, sn)
        where coalesce(s->>'id', '') not like 'supplier_%'
      ), '[]'::jsonb),
      'manual_products', coalesce((
        select jsonb_agg(p order by pn)
        from jsonb_array_elements(coalesce(item->'products', '[]'::jsonb)) with ordinality pt(p, pn)
        where nullif(coalesce(p->>'supplierCatalogId', ''), '') is null
      ), '[]'::jsonb)
    ) order by n
  ), '[]'::jsonb)
  into new_manual_games
  from jsonb_array_elements(p_tree) with ordinality t(item, n)
  where coalesce(item->>'id', '') not like 'supplier_%';

  if old_manual_games is distinct from new_manual_games then
    raise exception 'unrelated_catalog_changes_denied';
  end if;

  insert into public.system_kv(key, value, updated_at) values
    ('games_tree', p_tree, now()),
    ('nzm_jkr_games_tree', p_tree, now())
    on conflict(key) do update set value = excluded.value, updated_at = excluded.updated_at;

  return jsonb_build_object('ok', true, 'updatedAt', now());
end;
$$;

revoke all on function public.erp_supplier_catalog_commit(jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.erp_supplier_catalog_commit(jsonb, jsonb) to service_role;
notify pgrst, 'reload schema';
