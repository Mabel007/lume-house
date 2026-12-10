-- Disposable local fixtures only. Never connects to or seeds a hosted project.
alter table auth.users add column email text;
alter table auth.users add column email_confirmed_at timestamptz;
insert into auth.users(id,email,email_confirmed_at)
select ('91000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
       'user'||n||'@example.test',
       case when n=6 then null else clock_timestamp() end
from generate_series(1,10) n;
select public.set_business_admin(('91000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,true,'Isolated invitation fixture') from generate_series(1,3) n;
select public.prepare_business_role_contract_v3(
  'staging','gscihjjwhmvddrmcfpxp','91000000-0000-4000-8000-000000000001',
  '92000000-0000-4000-8000-000000000001','Isolated invitation Owner');
select public.activate_business_role_contract_v3((select jsonb_agg(jsonb_build_object(
  'user_id',a.user_id,
  'expected_updated_at',a.updated_at,
  'expected_revision',coalesce(r.revision,0),
  'active',true,
  'role',case a.user_id::text
    when '91000000-0000-4000-8000-000000000001' then 'owner'
    when '91000000-0000-4000-8000-000000000002' then 'admin'
    else 'staff' end,
  'access_kind','permanent') order by a.user_id)
  from public.business_admins a left join public.business_roles r using(user_id)),
  false,'92000000-0000-4000-8000-000000000002','Isolated invitation mapping','Isolated fixture');
