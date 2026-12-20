INSERT INTO miniapp_asset (scene,name,link_value,sort_order,enabled,created_at,updated_at)
SELECT 'bottom_tab','案例','/pages/cases/index',85,1,NOW(),NOW()
WHERE NOT EXISTS (SELECT 1 FROM miniapp_asset WHERE scene='bottom_tab'
  AND (name='案例' OR link_value='/pages/cases/index'));
