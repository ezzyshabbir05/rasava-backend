import { relations } from "drizzle-orm/relations";
import { outlets, users, tenants, authAccounts, authSessions, idempotencyKeys, outletMasterStations, masterStationTokens, pairingRequests, outletLicenses, licensePlans, paymentBatches, licenseTransactions, masterStationEvents, outletSyncCursors, outletSettings, orderChannels, paymentMethods, kitchenStations, cancellationReasons, cookingInstructionPresets, userOutletAccess, floorSections, diningTables, menuCategories, menuItems, menuItemVariations, addonGroups, addonOptions, menuItemAddonGroups, menuItemPriceOverrides, discounts, customers, customerLedgerEntries, reservations, waitlistEntries, orders, orderItems, kitchenOrderTickets, invoices, payments, syncEventReceipts, posAuditLogs, cashShifts, dayEndReports, suppliers, inventoryItems, inventoryItemUnits, recipes, stockBatches, productionBatches, productionBatchInputs, stockLedger, wastageLogs, stockCounts, stockCountItems, supplierItemPrices, purchaseOrders, purchaseOrderItems, goodsReceiptNotes, grnItems, purchaseReturns, purchaseReturnItems, supplierPayments, userOutletPermissions, outletDocSequences, outletOrderChannels, outletPaymentMethods, recipeLines } from "./index";

export const usersRelations = relations(users, ({one, many}) => ({
	outlet: one(outlets, {
		fields: [users.primaryOutletId],
		references: [outlets.id]
	}),
	tenant: one(tenants, {
		fields: [users.tenantId],
		references: [tenants.id]
	}),
	authAccounts: many(authAccounts),
	authSessions: many(authSessions),
	idempotencyKeys: many(idempotencyKeys),
	pairingRequests: many(pairingRequests),
	outletLicenses: many(outletLicenses),
	paymentBatches: many(paymentBatches),
	licenseTransactions_performedByUserId: many(licenseTransactions, {
		relationName: "licenseTransactions_performedByUserId_users_id"
	}),
	licenseTransactions_voidedByUserId: many(licenseTransactions, {
		relationName: "licenseTransactions_voidedByUserId_users_id"
	}),
	masterStationEvents: many(masterStationEvents),
	userOutletAccesses_updatedByUserId: many(userOutletAccess, {
		relationName: "userOutletAccess_updatedByUserId_users_id"
	}),
	userOutletAccesses_userId: many(userOutletAccess, {
		relationName: "userOutletAccess_userId_users_id"
	}),
	syncEventReceipts: many(syncEventReceipts),
}));

export const outletsRelations = relations(outlets, ({one, many}) => ({
	users: many(users),
	pairingRequests: many(pairingRequests),
	tenant: one(tenants, {
		fields: [outlets.tenantId],
		references: [tenants.id]
	}),
	outletLicenses: many(outletLicenses),
	licenseTransactions: many(licenseTransactions),
	outletMasterStations: many(outletMasterStations),
	outletSyncCursors: many(outletSyncCursors),
	outletSettings: many(outletSettings),
	kitchenStations: many(kitchenStations),
	cookingInstructionPresets: many(cookingInstructionPresets),
	userOutletAccesses: many(userOutletAccess),
	floorSections: many(floorSections),
	diningTables: many(diningTables),
	menuCategories: many(menuCategories),
	menuItems: many(menuItems),
	addonGroups: many(addonGroups),
	discounts: many(discounts),
	customers: many(customers),
	reservations: many(reservations),
	waitlistEntries: many(waitlistEntries),
	orders: many(orders),
	syncEventReceipts: many(syncEventReceipts),
	posAuditLogs: many(posAuditLogs),
	cashShifts: many(cashShifts),
	dayEndReports: many(dayEndReports),
	inventoryItems: many(inventoryItems),
	recipes: many(recipes),
	stockLedgers: many(stockLedger),
	wastageLogs: many(wastageLogs),
	stockCounts: many(stockCounts),
	purchaseOrders: many(purchaseOrders),
	goodsReceiptNotes: many(goodsReceiptNotes),
	purchaseReturns: many(purchaseReturns),
	supplierPayments: many(supplierPayments),
	outletDocSequences: many(outletDocSequences),
	outletOrderChannels: many(outletOrderChannels),
	outletPaymentMethods: many(outletPaymentMethods),
}));

export const tenantsRelations = relations(tenants, ({many}) => ({
	users: many(users),
	pairingRequests: many(pairingRequests),
	outlets: many(outlets),
	outletLicenses: many(outletLicenses),
	paymentBatches: many(paymentBatches),
	licenseTransactions: many(licenseTransactions),
	outletMasterStations: many(outletMasterStations),
	masterStationEvents: many(masterStationEvents),
	outletSyncCursors: many(outletSyncCursors),
	outletSettings: many(outletSettings),
	orderChannels: many(orderChannels),
	paymentMethods: many(paymentMethods),
	kitchenStations: many(kitchenStations),
	cancellationReasons: many(cancellationReasons),
	cookingInstructionPresets: many(cookingInstructionPresets),
	userOutletAccesses: many(userOutletAccess),
	floorSections: many(floorSections),
	diningTables: many(diningTables),
	menuCategories: many(menuCategories),
	menuItems: many(menuItems),
	menuItemVariations: many(menuItemVariations),
	addonGroups: many(addonGroups),
	addonOptions: many(addonOptions),
	menuItemAddonGroups: many(menuItemAddonGroups),
	menuItemPriceOverrides: many(menuItemPriceOverrides),
	discounts: many(discounts),
	customers: many(customers),
	customerLedgerEntries: many(customerLedgerEntries),
	reservations: many(reservations),
	waitlistEntries: many(waitlistEntries),
	orders: many(orders),
	orderItems: many(orderItems),
	kitchenOrderTickets: many(kitchenOrderTickets),
	invoices: many(invoices),
	payments: many(payments),
	syncEventReceipts: many(syncEventReceipts),
	posAuditLogs: many(posAuditLogs),
	cashShifts: many(cashShifts),
	dayEndReports: many(dayEndReports),
	suppliers: many(suppliers),
	inventoryItems: many(inventoryItems),
	inventoryItemUnits: many(inventoryItemUnits),
	recipes: many(recipes),
	stockBatches: many(stockBatches),
	productionBatches: many(productionBatches),
	productionBatchInputs: many(productionBatchInputs),
	stockLedgers: many(stockLedger),
	wastageLogs: many(wastageLogs),
	stockCounts: many(stockCounts),
	stockCountItems: many(stockCountItems),
	supplierItemPrices: many(supplierItemPrices),
	purchaseOrders: many(purchaseOrders),
	purchaseOrderItems: many(purchaseOrderItems),
	goodsReceiptNotes: many(goodsReceiptNotes),
	grnItems: many(grnItems),
	purchaseReturns: many(purchaseReturns),
	purchaseReturnItems: many(purchaseReturnItems),
	supplierPayments: many(supplierPayments),
	userOutletPermissions: many(userOutletPermissions),
	outletDocSequences: many(outletDocSequences),
	outletOrderChannels: many(outletOrderChannels),
	outletPaymentMethods: many(outletPaymentMethods),
	recipeLines: many(recipeLines),
}));

export const authAccountsRelations = relations(authAccounts, ({one}) => ({
	user: one(users, {
		fields: [authAccounts.userId],
		references: [users.id]
	}),
}));

export const authSessionsRelations = relations(authSessions, ({one}) => ({
	user: one(users, {
		fields: [authSessions.userId],
		references: [users.id]
	}),
}));

export const idempotencyKeysRelations = relations(idempotencyKeys, ({one}) => ({
	user: one(users, {
		fields: [idempotencyKeys.actorUserId],
		references: [users.id]
	}),
}));

export const masterStationTokensRelations = relations(masterStationTokens, ({one}) => ({
	outletMasterStation: one(outletMasterStations, {
		fields: [masterStationTokens.stationId],
		references: [outletMasterStations.id]
	}),
}));

export const outletMasterStationsRelations = relations(outletMasterStations, ({one, many}) => ({
	masterStationTokens: many(masterStationTokens),
	outlet: one(outlets, {
		fields: [outletMasterStations.tenantId],
		references: [outlets.id]
	}),
	tenant: one(tenants, {
		fields: [outletMasterStations.tenantId],
		references: [tenants.id]
	}),
	masterStationEvents: many(masterStationEvents),
	orders: many(orders),
}));

export const pairingRequestsRelations = relations(pairingRequests, ({one}) => ({
	user: one(users, {
		fields: [pairingRequests.approvedByUserId],
		references: [users.id]
	}),
	outlet: one(outlets, {
		fields: [pairingRequests.approvedTenantId],
		references: [outlets.id]
	}),
	tenant: one(tenants, {
		fields: [pairingRequests.approvedTenantId],
		references: [tenants.id]
	}),
}));

export const outletLicensesRelations = relations(outletLicenses, ({one, many}) => ({
	outlet: one(outlets, {
		fields: [outletLicenses.tenantId],
		references: [outlets.id]
	}),
	licensePlan: one(licensePlans, {
		fields: [outletLicenses.planId],
		references: [licensePlans.id]
	}),
	tenant: one(tenants, {
		fields: [outletLicenses.tenantId],
		references: [tenants.id]
	}),
	user: one(users, {
		fields: [outletLicenses.updatedByUserId],
		references: [users.id]
	}),
	licenseTransactions: many(licenseTransactions),
}));

export const licensePlansRelations = relations(licensePlans, ({many}) => ({
	outletLicenses: many(outletLicenses),
	licenseTransactions: many(licenseTransactions),
}));

export const paymentBatchesRelations = relations(paymentBatches, ({one, many}) => ({
	user: one(users, {
		fields: [paymentBatches.performedByUserId],
		references: [users.id]
	}),
	tenant: one(tenants, {
		fields: [paymentBatches.tenantId],
		references: [tenants.id]
	}),
	licenseTransactions: many(licenseTransactions),
}));

export const licenseTransactionsRelations = relations(licenseTransactions, ({one, many}) => ({
	outlet: one(outlets, {
		fields: [licenseTransactions.tenantId],
		references: [outlets.id]
	}),
	outletLicense: one(outletLicenses, {
		fields: [licenseTransactions.tenantId],
		references: [outletLicenses.id]
	}),
	paymentBatch: one(paymentBatches, {
		fields: [licenseTransactions.paymentBatchId],
		references: [paymentBatches.id]
	}),
	user_performedByUserId: one(users, {
		fields: [licenseTransactions.performedByUserId],
		references: [users.id],
		relationName: "licenseTransactions_performedByUserId_users_id"
	}),
	licensePlan: one(licensePlans, {
		fields: [licenseTransactions.planId],
		references: [licensePlans.id]
	}),
	licenseTransaction: one(licenseTransactions, {
		fields: [licenseTransactions.reversesTransactionId],
		references: [licenseTransactions.id],
		relationName: "licenseTransactions_reversesTransactionId_licenseTransactions_id"
	}),
	licenseTransactions: many(licenseTransactions, {
		relationName: "licenseTransactions_reversesTransactionId_licenseTransactions_id"
	}),
	tenant: one(tenants, {
		fields: [licenseTransactions.tenantId],
		references: [tenants.id]
	}),
	user_voidedByUserId: one(users, {
		fields: [licenseTransactions.voidedByUserId],
		references: [users.id],
		relationName: "licenseTransactions_voidedByUserId_users_id"
	}),
}));

export const masterStationEventsRelations = relations(masterStationEvents, ({one}) => ({
	user: one(users, {
		fields: [masterStationEvents.actorUserId],
		references: [users.id]
	}),
	outletMasterStation: one(outletMasterStations, {
		fields: [masterStationEvents.tenantId],
		references: [outletMasterStations.id]
	}),
	tenant: one(tenants, {
		fields: [masterStationEvents.tenantId],
		references: [tenants.id]
	}),
}));

export const outletSyncCursorsRelations = relations(outletSyncCursors, ({one}) => ({
	outlet: one(outlets, {
		fields: [outletSyncCursors.outletId],
		references: [outlets.id]
	}),
	tenant: one(tenants, {
		fields: [outletSyncCursors.tenantId],
		references: [tenants.id]
	}),
}));

export const outletSettingsRelations = relations(outletSettings, ({one}) => ({
	outlet: one(outlets, {
		fields: [outletSettings.outletId],
		references: [outlets.id]
	}),
	tenant: one(tenants, {
		fields: [outletSettings.tenantId],
		references: [tenants.id]
	}),
}));

export const orderChannelsRelations = relations(orderChannels, ({one, many}) => ({
	tenant: one(tenants, {
		fields: [orderChannels.tenantId],
		references: [tenants.id]
	}),
	outletOrderChannels: many(outletOrderChannels),
}));

export const paymentMethodsRelations = relations(paymentMethods, ({one, many}) => ({
	tenant: one(tenants, {
		fields: [paymentMethods.tenantId],
		references: [tenants.id]
	}),
	outletPaymentMethods: many(outletPaymentMethods),
}));

export const kitchenStationsRelations = relations(kitchenStations, ({one}) => ({
	outlet: one(outlets, {
		fields: [kitchenStations.tenantId],
		references: [outlets.id]
	}),
	tenant: one(tenants, {
		fields: [kitchenStations.tenantId],
		references: [tenants.id]
	}),
}));

export const cancellationReasonsRelations = relations(cancellationReasons, ({one}) => ({
	tenant: one(tenants, {
		fields: [cancellationReasons.tenantId],
		references: [tenants.id]
	}),
}));

export const cookingInstructionPresetsRelations = relations(cookingInstructionPresets, ({one}) => ({
	outlet: one(outlets, {
		fields: [cookingInstructionPresets.tenantId],
		references: [outlets.id]
	}),
	tenant: one(tenants, {
		fields: [cookingInstructionPresets.tenantId],
		references: [tenants.id]
	}),
}));

export const userOutletAccessRelations = relations(userOutletAccess, ({one, many}) => ({
	outlet: one(outlets, {
		fields: [userOutletAccess.tenantId],
		references: [outlets.id]
	}),
	tenant: one(tenants, {
		fields: [userOutletAccess.tenantId],
		references: [tenants.id]
	}),
	user_updatedByUserId: one(users, {
		fields: [userOutletAccess.updatedByUserId],
		references: [users.id],
		relationName: "userOutletAccess_updatedByUserId_users_id"
	}),
	user_userId: one(users, {
		fields: [userOutletAccess.userId],
		references: [users.id],
		relationName: "userOutletAccess_userId_users_id"
	}),
	userOutletPermissions: many(userOutletPermissions),
}));

export const floorSectionsRelations = relations(floorSections, ({one, many}) => ({
	outlet: one(outlets, {
		fields: [floorSections.tenantId],
		references: [outlets.id]
	}),
	tenant: one(tenants, {
		fields: [floorSections.tenantId],
		references: [tenants.id]
	}),
	diningTables: many(diningTables),
	menuItemPriceOverrides: many(menuItemPriceOverrides),
}));

export const diningTablesRelations = relations(diningTables, ({one}) => ({
	outlet: one(outlets, {
		fields: [diningTables.tenantId],
		references: [outlets.id]
	}),
	floorSection: one(floorSections, {
		fields: [diningTables.tenantId],
		references: [floorSections.id]
	}),
	tenant: one(tenants, {
		fields: [diningTables.tenantId],
		references: [tenants.id]
	}),
}));

export const menuCategoriesRelations = relations(menuCategories, ({one, many}) => ({
	outlet: one(outlets, {
		fields: [menuCategories.tenantId],
		references: [outlets.id]
	}),
	tenant: one(tenants, {
		fields: [menuCategories.tenantId],
		references: [tenants.id]
	}),
	menuItems: many(menuItems),
}));

export const menuItemsRelations = relations(menuItems, ({one, many}) => ({
	menuCategory: one(menuCategories, {
		fields: [menuItems.tenantId],
		references: [menuCategories.id]
	}),
	outlet: one(outlets, {
		fields: [menuItems.tenantId],
		references: [outlets.id]
	}),
	tenant: one(tenants, {
		fields: [menuItems.tenantId],
		references: [tenants.id]
	}),
	menuItemVariations: many(menuItemVariations),
	menuItemAddonGroups: many(menuItemAddonGroups),
	menuItemPriceOverrides: many(menuItemPriceOverrides),
}));

export const menuItemVariationsRelations = relations(menuItemVariations, ({one, many}) => ({
	menuItem: one(menuItems, {
		fields: [menuItemVariations.tenantId],
		references: [menuItems.id]
	}),
	tenant: one(tenants, {
		fields: [menuItemVariations.tenantId],
		references: [tenants.id]
	}),
	menuItemAddonGroups: many(menuItemAddonGroups),
	menuItemPriceOverrides: many(menuItemPriceOverrides),
}));

export const addonGroupsRelations = relations(addonGroups, ({one, many}) => ({
	outlet: one(outlets, {
		fields: [addonGroups.tenantId],
		references: [outlets.id]
	}),
	tenant: one(tenants, {
		fields: [addonGroups.tenantId],
		references: [tenants.id]
	}),
	addonOptions: many(addonOptions),
	menuItemAddonGroups: many(menuItemAddonGroups),
}));

export const addonOptionsRelations = relations(addonOptions, ({one}) => ({
	addonGroup: one(addonGroups, {
		fields: [addonOptions.tenantId],
		references: [addonGroups.id]
	}),
	tenant: one(tenants, {
		fields: [addonOptions.tenantId],
		references: [tenants.id]
	}),
}));

export const menuItemAddonGroupsRelations = relations(menuItemAddonGroups, ({one}) => ({
	addonGroup: one(addonGroups, {
		fields: [menuItemAddonGroups.tenantId],
		references: [addonGroups.id]
	}),
	menuItem: one(menuItems, {
		fields: [menuItemAddonGroups.tenantId],
		references: [menuItems.id]
	}),
	menuItemVariation: one(menuItemVariations, {
		fields: [menuItemAddonGroups.tenantId],
		references: [menuItemVariations.id]
	}),
	tenant: one(tenants, {
		fields: [menuItemAddonGroups.tenantId],
		references: [tenants.id]
	}),
}));

export const menuItemPriceOverridesRelations = relations(menuItemPriceOverrides, ({one}) => ({
	menuItem: one(menuItems, {
		fields: [menuItemPriceOverrides.tenantId],
		references: [menuItems.id]
	}),
	menuItemVariation: one(menuItemVariations, {
		fields: [menuItemPriceOverrides.tenantId],
		references: [menuItemVariations.id]
	}),
	floorSection: one(floorSections, {
		fields: [menuItemPriceOverrides.tenantId],
		references: [floorSections.id]
	}),
	tenant: one(tenants, {
		fields: [menuItemPriceOverrides.tenantId],
		references: [tenants.id]
	}),
}));

export const discountsRelations = relations(discounts, ({one}) => ({
	outlet: one(outlets, {
		fields: [discounts.tenantId],
		references: [outlets.id]
	}),
	tenant: one(tenants, {
		fields: [discounts.tenantId],
		references: [tenants.id]
	}),
}));

export const customersRelations = relations(customers, ({one, many}) => ({
	outlet: one(outlets, {
		fields: [customers.tenantId],
		references: [outlets.id]
	}),
	tenant: one(tenants, {
		fields: [customers.tenantId],
		references: [tenants.id]
	}),
	customerLedgerEntries: many(customerLedgerEntries),
}));

export const customerLedgerEntriesRelations = relations(customerLedgerEntries, ({one}) => ({
	customer: one(customers, {
		fields: [customerLedgerEntries.tenantId],
		references: [customers.id]
	}),
	tenant: one(tenants, {
		fields: [customerLedgerEntries.tenantId],
		references: [tenants.id]
	}),
}));

export const reservationsRelations = relations(reservations, ({one}) => ({
	outlet: one(outlets, {
		fields: [reservations.tenantId],
		references: [outlets.id]
	}),
	tenant: one(tenants, {
		fields: [reservations.tenantId],
		references: [tenants.id]
	}),
}));

export const waitlistEntriesRelations = relations(waitlistEntries, ({one}) => ({
	outlet: one(outlets, {
		fields: [waitlistEntries.tenantId],
		references: [outlets.id]
	}),
	tenant: one(tenants, {
		fields: [waitlistEntries.tenantId],
		references: [tenants.id]
	}),
}));

export const ordersRelations = relations(orders, ({one, many}) => ({
	outlet: one(outlets, {
		fields: [orders.tenantId],
		references: [outlets.id]
	}),
	outletMasterStation: one(outletMasterStations, {
		fields: [orders.stationId],
		references: [outletMasterStations.id]
	}),
	tenant: one(tenants, {
		fields: [orders.tenantId],
		references: [tenants.id]
	}),
	orderItems: many(orderItems),
	kitchenOrderTickets: many(kitchenOrderTickets),
	invoices: many(invoices),
	payments: many(payments),
}));

export const orderItemsRelations = relations(orderItems, ({one}) => ({
	order: one(orders, {
		fields: [orderItems.tenantId],
		references: [orders.id]
	}),
	tenant: one(tenants, {
		fields: [orderItems.tenantId],
		references: [tenants.id]
	}),
}));

export const kitchenOrderTicketsRelations = relations(kitchenOrderTickets, ({one}) => ({
	order: one(orders, {
		fields: [kitchenOrderTickets.tenantId],
		references: [orders.id]
	}),
	tenant: one(tenants, {
		fields: [kitchenOrderTickets.tenantId],
		references: [tenants.id]
	}),
}));

export const invoicesRelations = relations(invoices, ({one, many}) => ({
	order: one(orders, {
		fields: [invoices.tenantId],
		references: [orders.id]
	}),
	invoice: one(invoices, {
		fields: [invoices.tenantId],
		references: [invoices.id],
		relationName: "invoices_tenantId_invoices_id"
	}),
	invoices: many(invoices, {
		relationName: "invoices_tenantId_invoices_id"
	}),
	tenant: one(tenants, {
		fields: [invoices.tenantId],
		references: [tenants.id]
	}),
	payments: many(payments),
}));

export const paymentsRelations = relations(payments, ({one}) => ({
	invoice: one(invoices, {
		fields: [payments.tenantId],
		references: [invoices.id]
	}),
	order: one(orders, {
		fields: [payments.tenantId],
		references: [orders.id]
	}),
	tenant: one(tenants, {
		fields: [payments.tenantId],
		references: [tenants.id]
	}),
}));

export const syncEventReceiptsRelations = relations(syncEventReceipts, ({one}) => ({
	outlet: one(outlets, {
		fields: [syncEventReceipts.tenantId],
		references: [outlets.id]
	}),
	user: one(users, {
		fields: [syncEventReceipts.resolvedByUserId],
		references: [users.id]
	}),
	tenant: one(tenants, {
		fields: [syncEventReceipts.tenantId],
		references: [tenants.id]
	}),
}));

export const posAuditLogsRelations = relations(posAuditLogs, ({one}) => ({
	outlet: one(outlets, {
		fields: [posAuditLogs.tenantId],
		references: [outlets.id]
	}),
	tenant: one(tenants, {
		fields: [posAuditLogs.tenantId],
		references: [tenants.id]
	}),
}));

export const cashShiftsRelations = relations(cashShifts, ({one}) => ({
	outlet: one(outlets, {
		fields: [cashShifts.tenantId],
		references: [outlets.id]
	}),
	tenant: one(tenants, {
		fields: [cashShifts.tenantId],
		references: [tenants.id]
	}),
}));

export const dayEndReportsRelations = relations(dayEndReports, ({one}) => ({
	outlet: one(outlets, {
		fields: [dayEndReports.tenantId],
		references: [outlets.id]
	}),
	tenant: one(tenants, {
		fields: [dayEndReports.tenantId],
		references: [tenants.id]
	}),
}));

export const suppliersRelations = relations(suppliers, ({one, many}) => ({
	tenant: one(tenants, {
		fields: [suppliers.tenantId],
		references: [tenants.id]
	}),
	inventoryItems: many(inventoryItems),
	supplierItemPrices: many(supplierItemPrices),
	purchaseOrders: many(purchaseOrders),
	goodsReceiptNotes: many(goodsReceiptNotes),
	purchaseReturns: many(purchaseReturns),
	supplierPayments: many(supplierPayments),
}));

export const inventoryItemsRelations = relations(inventoryItems, ({one, many}) => ({
	outlet: one(outlets, {
		fields: [inventoryItems.tenantId],
		references: [outlets.id]
	}),
	supplier: one(suppliers, {
		fields: [inventoryItems.tenantId],
		references: [suppliers.id]
	}),
	tenant: one(tenants, {
		fields: [inventoryItems.tenantId],
		references: [tenants.id]
	}),
	inventoryItemUnits: many(inventoryItemUnits),
	stockBatches: many(stockBatches),
	productionBatches: many(productionBatches),
	productionBatchInputs: many(productionBatchInputs),
	stockLedgers: many(stockLedger),
	wastageLogs: many(wastageLogs),
	stockCountItems: many(stockCountItems),
	supplierItemPrices: many(supplierItemPrices),
	purchaseOrderItems: many(purchaseOrderItems),
	grnItems: many(grnItems),
	purchaseReturnItems: many(purchaseReturnItems),
	recipeLines: many(recipeLines),
}));

export const inventoryItemUnitsRelations = relations(inventoryItemUnits, ({one}) => ({
	inventoryItem: one(inventoryItems, {
		fields: [inventoryItemUnits.tenantId],
		references: [inventoryItems.id]
	}),
	tenant: one(tenants, {
		fields: [inventoryItemUnits.tenantId],
		references: [tenants.id]
	}),
}));

export const recipesRelations = relations(recipes, ({one, many}) => ({
	outlet: one(outlets, {
		fields: [recipes.tenantId],
		references: [outlets.id]
	}),
	tenant: one(tenants, {
		fields: [recipes.tenantId],
		references: [tenants.id]
	}),
	recipeLines: many(recipeLines),
}));

export const stockBatchesRelations = relations(stockBatches, ({one}) => ({
	inventoryItem: one(inventoryItems, {
		fields: [stockBatches.tenantId],
		references: [inventoryItems.id]
	}),
	tenant: one(tenants, {
		fields: [stockBatches.tenantId],
		references: [tenants.id]
	}),
}));

export const productionBatchesRelations = relations(productionBatches, ({one, many}) => ({
	inventoryItem: one(inventoryItems, {
		fields: [productionBatches.tenantId],
		references: [inventoryItems.id]
	}),
	tenant: one(tenants, {
		fields: [productionBatches.tenantId],
		references: [tenants.id]
	}),
	productionBatchInputs: many(productionBatchInputs),
}));

export const productionBatchInputsRelations = relations(productionBatchInputs, ({one}) => ({
	inventoryItem: one(inventoryItems, {
		fields: [productionBatchInputs.tenantId],
		references: [inventoryItems.id]
	}),
	productionBatch: one(productionBatches, {
		fields: [productionBatchInputs.tenantId],
		references: [productionBatches.id]
	}),
	tenant: one(tenants, {
		fields: [productionBatchInputs.tenantId],
		references: [tenants.id]
	}),
}));

export const stockLedgerRelations = relations(stockLedger, ({one}) => ({
	inventoryItem: one(inventoryItems, {
		fields: [stockLedger.tenantId],
		references: [inventoryItems.id]
	}),
	outlet: one(outlets, {
		fields: [stockLedger.tenantId],
		references: [outlets.id]
	}),
	tenant: one(tenants, {
		fields: [stockLedger.tenantId],
		references: [tenants.id]
	}),
}));

export const wastageLogsRelations = relations(wastageLogs, ({one}) => ({
	inventoryItem: one(inventoryItems, {
		fields: [wastageLogs.tenantId],
		references: [inventoryItems.id]
	}),
	outlet: one(outlets, {
		fields: [wastageLogs.tenantId],
		references: [outlets.id]
	}),
	tenant: one(tenants, {
		fields: [wastageLogs.tenantId],
		references: [tenants.id]
	}),
}));

export const stockCountsRelations = relations(stockCounts, ({one, many}) => ({
	outlet: one(outlets, {
		fields: [stockCounts.tenantId],
		references: [outlets.id]
	}),
	tenant: one(tenants, {
		fields: [stockCounts.tenantId],
		references: [tenants.id]
	}),
	stockCountItems: many(stockCountItems),
}));

export const stockCountItemsRelations = relations(stockCountItems, ({one}) => ({
	inventoryItem: one(inventoryItems, {
		fields: [stockCountItems.tenantId],
		references: [inventoryItems.id]
	}),
	stockCount: one(stockCounts, {
		fields: [stockCountItems.tenantId],
		references: [stockCounts.id]
	}),
	tenant: one(tenants, {
		fields: [stockCountItems.tenantId],
		references: [tenants.id]
	}),
}));

export const supplierItemPricesRelations = relations(supplierItemPrices, ({one}) => ({
	inventoryItem: one(inventoryItems, {
		fields: [supplierItemPrices.tenantId],
		references: [inventoryItems.id]
	}),
	supplier: one(suppliers, {
		fields: [supplierItemPrices.tenantId],
		references: [suppliers.id]
	}),
	tenant: one(tenants, {
		fields: [supplierItemPrices.tenantId],
		references: [tenants.id]
	}),
}));

export const purchaseOrdersRelations = relations(purchaseOrders, ({one, many}) => ({
	outlet: one(outlets, {
		fields: [purchaseOrders.tenantId],
		references: [outlets.id]
	}),
	supplier: one(suppliers, {
		fields: [purchaseOrders.tenantId],
		references: [suppliers.id]
	}),
	tenant: one(tenants, {
		fields: [purchaseOrders.tenantId],
		references: [tenants.id]
	}),
	purchaseOrderItems: many(purchaseOrderItems),
	goodsReceiptNotes: many(goodsReceiptNotes),
}));

export const purchaseOrderItemsRelations = relations(purchaseOrderItems, ({one, many}) => ({
	inventoryItem: one(inventoryItems, {
		fields: [purchaseOrderItems.tenantId],
		references: [inventoryItems.id]
	}),
	purchaseOrder: one(purchaseOrders, {
		fields: [purchaseOrderItems.tenantId],
		references: [purchaseOrders.id]
	}),
	tenant: one(tenants, {
		fields: [purchaseOrderItems.tenantId],
		references: [tenants.id]
	}),
	grnItems: many(grnItems),
}));

export const goodsReceiptNotesRelations = relations(goodsReceiptNotes, ({one, many}) => ({
	outlet: one(outlets, {
		fields: [goodsReceiptNotes.tenantId],
		references: [outlets.id]
	}),
	purchaseOrder: one(purchaseOrders, {
		fields: [goodsReceiptNotes.tenantId],
		references: [purchaseOrders.id]
	}),
	supplier: one(suppliers, {
		fields: [goodsReceiptNotes.tenantId],
		references: [suppliers.id]
	}),
	tenant: one(tenants, {
		fields: [goodsReceiptNotes.tenantId],
		references: [tenants.id]
	}),
	grnItems: many(grnItems),
	purchaseReturns: many(purchaseReturns),
	supplierPayments: many(supplierPayments),
}));

export const grnItemsRelations = relations(grnItems, ({one}) => ({
	goodsReceiptNote: one(goodsReceiptNotes, {
		fields: [grnItems.tenantId],
		references: [goodsReceiptNotes.id]
	}),
	inventoryItem: one(inventoryItems, {
		fields: [grnItems.tenantId],
		references: [inventoryItems.id]
	}),
	purchaseOrderItem: one(purchaseOrderItems, {
		fields: [grnItems.poItemId],
		references: [purchaseOrderItems.id]
	}),
	tenant: one(tenants, {
		fields: [grnItems.tenantId],
		references: [tenants.id]
	}),
}));

export const purchaseReturnsRelations = relations(purchaseReturns, ({one, many}) => ({
	goodsReceiptNote: one(goodsReceiptNotes, {
		fields: [purchaseReturns.tenantId],
		references: [goodsReceiptNotes.id]
	}),
	outlet: one(outlets, {
		fields: [purchaseReturns.tenantId],
		references: [outlets.id]
	}),
	supplier: one(suppliers, {
		fields: [purchaseReturns.tenantId],
		references: [suppliers.id]
	}),
	tenant: one(tenants, {
		fields: [purchaseReturns.tenantId],
		references: [tenants.id]
	}),
	purchaseReturnItems: many(purchaseReturnItems),
}));

export const purchaseReturnItemsRelations = relations(purchaseReturnItems, ({one}) => ({
	inventoryItem: one(inventoryItems, {
		fields: [purchaseReturnItems.tenantId],
		references: [inventoryItems.id]
	}),
	purchaseReturn: one(purchaseReturns, {
		fields: [purchaseReturnItems.tenantId],
		references: [purchaseReturns.id]
	}),
	tenant: one(tenants, {
		fields: [purchaseReturnItems.tenantId],
		references: [tenants.id]
	}),
}));

export const supplierPaymentsRelations = relations(supplierPayments, ({one}) => ({
	goodsReceiptNote: one(goodsReceiptNotes, {
		fields: [supplierPayments.tenantId],
		references: [goodsReceiptNotes.id]
	}),
	outlet: one(outlets, {
		fields: [supplierPayments.tenantId],
		references: [outlets.id]
	}),
	supplier: one(suppliers, {
		fields: [supplierPayments.tenantId],
		references: [suppliers.id]
	}),
	tenant: one(tenants, {
		fields: [supplierPayments.tenantId],
		references: [tenants.id]
	}),
}));

export const userOutletPermissionsRelations = relations(userOutletPermissions, ({one}) => ({
	tenant: one(tenants, {
		fields: [userOutletPermissions.tenantId],
		references: [tenants.id]
	}),
	userOutletAccess: one(userOutletAccess, {
		fields: [userOutletPermissions.userId],
		references: [userOutletAccess.tenantId]
	}),
}));

export const outletDocSequencesRelations = relations(outletDocSequences, ({one}) => ({
	outlet: one(outlets, {
		fields: [outletDocSequences.tenantId],
		references: [outlets.id]
	}),
	tenant: one(tenants, {
		fields: [outletDocSequences.tenantId],
		references: [tenants.id]
	}),
}));

export const outletOrderChannelsRelations = relations(outletOrderChannels, ({one}) => ({
	outlet: one(outlets, {
		fields: [outletOrderChannels.outletId],
		references: [outlets.id]
	}),
	tenant: one(tenants, {
		fields: [outletOrderChannels.tenantId],
		references: [tenants.id]
	}),
	orderChannel: one(orderChannels, {
		fields: [outletOrderChannels.orderChannelCode],
		references: [orderChannels.tenantId]
	}),
}));

export const outletPaymentMethodsRelations = relations(outletPaymentMethods, ({one}) => ({
	outlet: one(outlets, {
		fields: [outletPaymentMethods.outletId],
		references: [outlets.id]
	}),
	tenant: one(tenants, {
		fields: [outletPaymentMethods.tenantId],
		references: [tenants.id]
	}),
	paymentMethod: one(paymentMethods, {
		fields: [outletPaymentMethods.paymentMethodCode],
		references: [paymentMethods.tenantId]
	}),
}));

export const recipeLinesRelations = relations(recipeLines, ({one}) => ({
	inventoryItem: one(inventoryItems, {
		fields: [recipeLines.inventoryItemId],
		references: [inventoryItems.id]
	}),
	recipe: one(recipes, {
		fields: [recipeLines.recipeId],
		references: [recipes.id]
	}),
	tenant: one(tenants, {
		fields: [recipeLines.tenantId],
		references: [tenants.id]
	}),
}));