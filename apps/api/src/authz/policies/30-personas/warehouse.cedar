// warehouse (legacy WH): household goods in storage, budgets (narrow scope).
// Its first grant: viewing the warehouse map with live stock
// (plans/in-progress/warehouse-map.md). Publishing a layout is not part of this
// role; that is sdk_admin's, workflow_developer's or tenant_admin's.
// Other warehouse permissions are still TBD.
permit (
  principal in Pegasus::Group::"warehouse",
  action in [
    Pegasus::Action::"ReadWarehouseMap"
  ],
  resource
);
