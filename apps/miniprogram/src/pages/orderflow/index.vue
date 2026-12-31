<template>
  <view class="orderflow-page">
    <view v-if="identityError" class="role-retry" @tap="loadIdentity">{{ identityError }} · 点此重试</view>
    <sj-order-page v-else-if="roleReady"
      :keyword="currentKeyword"
      :role="orderRole"
      :orders="workflows"
      :searched="currentSearched"
      :loading="currentLoading"
      :total="total"
      :active-status="activeStatus"
      :production="!!workCenter"
      :line-options="lineOptions"
      :active-line="line"
      :status-options="statusOptions"
      :more="more"
      @line-change="changeLine"
      @advance="advance"
      @rollback="rollback"
      @contact="contact"
      @more="loadMore"
      :active-mode="activeMode"
      :mode-options="orderModeOptions"
      :placeholder="searchPlaceholder"
      :list-title="listTitle"
      @search="handleSearch"
      @mode-change="handleModeChange"
      @status-change="handleStatusChange"
      @refresh="refreshCurrentView"
      @order-tap="handleOrderTap"
      @make-done="handleMakeDone"
      @delivery-done="handleDeliveryDone"
      @cancel-make="handleCancelMake"
      @cancel-delivery="handleCancelDelivery"
      @edit="handleEdit"
    >
      <template #inventory>
        <view v-if="inventoryLoading" class="orderflow-inventory__skeleton">
          <view class="orderflow-inventory__skeleton-card"></view>
          <view class="orderflow-inventory__skeleton-card"></view>
          <view class="orderflow-inventory__skeleton-card"></view>
        </view>

        <view v-else-if="inventoryGroups.length" class="orderflow-inventory">
          <view class="orderflow-inventory__summary">
            <text class="orderflow-inventory__title">库存列表</text>
            <text class="orderflow-inventory__count">{{ inventorySummary }}</text>
          </view>
          <sj-inventory-card
            v-for="group in inventoryGroups"
            :key="group.id || group.title"
            :group="group"
            :warehouses="inventoryWarehouses"
          />
        </view>

        <view v-else class="orderflow-inventory__empty">
          <view class="orderflow-inventory__empty-mark">{{ inventorySearched ? '0' : '?' }}</view>
          <text class="orderflow-inventory__empty-title">{{ inventorySearched ? '未找到库存' : '搜索库存' }}</text>
          <text class="orderflow-inventory__empty-text">输入商品编号、名称或颜色</text>
        </view>
      </template>
    </sj-order-page>

    <view v-if="editingOrder" class="orderflow-editor">
      <view class="orderflow-editor__mask" @tap="closeEdit"></view>
      <view class="orderflow-editor__sheet" @tap.stop>
        <view class="orderflow-editor__head">
          <view>
            <text class="orderflow-editor__title">编辑生产信息</text>
            <text class="orderflow-editor__subtitle">更新客户、产品和生产备注</text>
          </view>
          <button class="orderflow-editor__close" hover-class="none" @tap="closeEdit">取消</button>
        </view>

        <scroll-view class="orderflow-editor__body" scroll-y :show-scrollbar="false">
          <view class="orderflow-editor__field">
            <text class="orderflow-editor__label">客户名称</text>
            <input v-model="editForm.customer_name" class="orderflow-editor__input" placeholder="请输入客户名称" />
          </view>
          <view class="orderflow-editor__field">
            <text class="orderflow-editor__label">商品名称</text>
            <input v-model="editForm.goods_name" class="orderflow-editor__input" placeholder="请输入商品名称" />
          </view>
          <view class="orderflow-editor__field">
            <text class="orderflow-editor__label">商品颜色</text>
            <input v-model="editForm.goods_color" class="orderflow-editor__input" placeholder="请输入颜色" />
          </view>
          <view class="orderflow-editor__field">
            <text class="orderflow-editor__label">订单数量</text>
            <input v-model="editForm.order_quantity" class="orderflow-editor__input" type="number" placeholder="请输入数量" />
          </view>
          <view class="orderflow-editor__switch-row">
            <view>
              <text class="orderflow-editor__label">是否丝印</text>
              <text class="orderflow-editor__hint">生产确认</text>
            </view>
            <switch :checked="editForm.is_screen_print" color="#18181b" @change="handleScreenPrintChange" />
          </view>
          <view class="orderflow-editor__field">
            <text class="orderflow-editor__label">备注</text>
            <textarea v-model="editForm.remark" class="orderflow-editor__textarea" placeholder="填写备注" maxlength="200" />
          </view>
        </scroll-view>

        <view class="orderflow-editor__actions">
          <button class="orderflow-editor__secondary" hover-class="none" :disabled="savingEdit" @tap="closeEdit">取消</button>
          <button class="orderflow-editor__primary" hover-class="none" :disabled="savingEdit" @tap="submitEdit">
            {{ savingEdit ? '保存中' : '保存修改' }}
          </button>
        </view>
      </view>
    </view>
  </view>
</template>

<script>
import { canManageDesigns } from '../../api/design-admin';
import { canViewCustomerDesigns } from '../../api/design-customer';
import { getMiniInventoryList } from '../../api/inventory';
import { completeWorkflowOrderAction, getOrderFlow, saveWorkflowOrder } from '../../api/orders';
import SjInventoryCard from '../../components/sj-inventory-card/sj-inventory-card.vue';
import { progressCard, actionRequest, productionFilters, productionLines } from './queue.js';
import { request } from '../../api/request';
import SjOrderPage from '../../components/sj-order-page/sj-order-page.vue';
import { getAuthState, refreshCurrentUser, setAuthSession } from '../../stores/auth';
import {
  buildWorkflowOrderEditForm,
  buildWorkflowOrderSavePayload,
  filterWorkflowOrdersByStatus,
  sortWorkflowOrdersByProgress,
  updateWorkflowOrderFromEditForm,
  updateWorkflowOrderInPlace,
} from '../../utils/order';
import { canLoadOrdersByDefault, canRequestOrderList, getOrderPermissions, hasLinkedCustomer, productionCenter } from '../../utils/permission';
import { PAGE_ROUTES, navigateToPage, syncCustomTabBar, openCustomerService } from '../../utils/route';
import { buildShareOptions, buildTimelineShareOptions, enablePageShare } from '../../utils/share.js';

const ORDERFLOW_KEYWORD = 'sj_orderflow_keyword';

function cleanText(value) {
  return String(value || '').trim();
}

function firstText(...values) {
  return values.map(cleanText).find(Boolean) || '';
}

function getDesignImage(order = {}) {
  return firstText(
    order.design_image,
    order.designImage,
    order.design_draft_url,
    order.draft_image,
    order.artwork_url,
    order.cover,
    order.image,
  );
}

function getOrderId(order = {}) {
  return firstText(order.id, order.order_id, order.workflow_order_id, order.workflowOrderId);
}

function actionSuccessText(action) {
  if (action === 'delivery_done') return '已标记配送完成';
  if (action === 'delivery_cancel') return '已取消配送完成';
  if (action === 'make_cancel') return '已取消制作完成';
  return '已标记制作完成';
}

function actionLoadingText(action) {
  if (action === 'delivery_done') return '更新配送状态';
  if (action === 'delivery_cancel') return '取消配送完成';
  if (action === 'make_cancel') return '取消制作完成';
  return '更新制作状态';
}

export default {
  components: { SjOrderPage, SjInventoryCard },
  data() {
    return {
      workCenter: null,
      line: 'all',
      page: 1,
      more: false,
      sequence: 0,
      inventorySequence: 0,
      roleReady: false,
      identityError: '',
      accountKey: '',
      customerMode: false,
      loadVersion: 0,
      loading: false,
      activeMode: 'orders',
      keyword: '',
      activeStatus: 'all',
      searched: false,
      workflows: [],
      total: 0,
      inventoryKeyword: '',
      inventoryItems: [],
      inventoryGroups: [],
      inventoryWarehouses: [],
      inventoryTotal: 0,
      inventoryTotalQty: '0',
      inventorySearched: false,
      inventoryLoading: false,
      updatingOrderId: '',
      updatingAction: '',
      editingOrder: null,
      editForm: buildWorkflowOrderEditForm(),
      savingEdit: false,
      permissions: getOrderPermissions(getAuthState()),
    };
  },
  computed: {
    listTitle() {
      if (this.customerMode) return '我的定制订单';
      if (!this.workCenter) return '订单';
      return {uv:'礼盒制作（UV）',tea:'包茶工单',bag:'提袋印刷'}[this.line] || '全部工单';
    },
    lineOptions() {
      return productionLines(this.workCenter?.scopes);
    },
    statusOptions() {
      if (this.customerMode) return productionFilters('all').filter(item => item.value !== 'urgent');
      return this.workCenter ? productionFilters(this.line) : undefined;
    },
    orderRole() {
      if (this.workCenter) return 'employee';
      if (this.customerMode) return 'customer';
      if (this.permissions.canEdit) return 'employee';
      if (hasLinkedCustomer(getAuthState())) return 'customer';
      return 'guest';
    },
    canViewInventory() {
      if (this.workCenter) return ['admin', 'designer'].includes(this.workCenter.role);
      return !this.customerMode && this.permissions.canEdit;
    },
    canManageDesignOrders() {
      if (this.customerMode) return false;
      if (this.workCenter) return ['admin', 'designer'].includes(this.workCenter.role);
      const authState = getAuthState();
      return canManageDesigns(authState.token, authState.user);
    },
    canViewCustomerDesignOrders() {
      if (this.workCenter || !this.customerMode) return false;
      const authState = getAuthState();
      return canViewCustomerDesigns(authState.token, authState.user);
    },
    canViewDesigns() {
      return this.canManageDesignOrders || this.canViewCustomerDesignOrders;
    },
    orderModeOptions() {
      if (!this.canViewInventory && !this.canViewDesigns) return [];
      const options = [{ label: '订单与工单', value: 'orders' }];
      if (this.canViewInventory) options.push({ label: '查库存', value: 'inventory' });
      if (this.canViewDesigns) options.push({ label: '设计稿', value: 'designs' });
      return options;
    },
    currentKeyword() {
      return this.activeMode === 'inventory' ? this.inventoryKeyword : this.keyword;
    },
    currentLoading() {
      return this.activeMode === 'inventory' ? this.inventoryLoading : this.loading;
    },
    currentSearched() {
      return this.activeMode === 'inventory' ? this.inventorySearched : this.searched;
    },
    searchPlaceholder() {
      if (this.customerMode) return '搜索我的订单号或商品名称';
      if (this.workCenter && this.activeMode === 'orders') return '搜单号、客户、商品、规格、网版';
      return this.activeMode === 'inventory' ? '搜索商品编号、名称、颜色' : '搜索订单号、客户名称、商品名称';
    },
    inventorySummary() {
      const total = Number(this.inventoryTotal || this.inventoryGroups.length || this.inventoryItems.length || 0);
      const qty = this.inventoryTotalQty || '0';
      return total ? `${total} 款 · ${qty} 库存` : '';
    },
  },
  onShow() {
    enablePageShare();
    syncCustomTabBar(PAGE_ROUTES.order);
    return this.loadIdentity();
  },
  onHide() {
    this.loadVersion++;
    this.sequence++;
    this.inventorySequence++;
    this.workCenter = null;
    this.roleReady = false;
    this.loading = false;
  },
  onPullDownRefresh() {
    if (!this.roleReady && !this.workCenter) {
      uni.stopPullDownRefresh();
      return;
    }
    this.refreshCurrentView().finally(() => uni.stopPullDownRefresh());
  },
  onShareAppMessage() {
    return buildShareOptions({
      title: '肆计包装订单查询',
      path: PAGE_ROUTES.order,
    });
  },
  onShareTimeline() {
    return buildTimelineShareOptions({
      title: '肆计包装订单查询',
      path: PAGE_ROUTES.order,
    });
  },
  methods: {
    async loadIdentity() {
      this.identityError = '';
      const version = ++this.loadVersion;
      const { token } = getAuthState();
      this.roleReady = false;
      this.workCenter = null;
      this.editingOrder = null;
      this.clearOrders();
      this.clearInventory();
      this.customerMode = false;
      if (token) {
        try {
          const center = await request('/api/mini/user/center');
          if (version !== this.loadVersion || token !== getAuthState().token) return;
          const accountKey = [center.user?.id, center.role, center.user?.linked_party_id].join(':');
          const accountChanged = this.accountKey !== accountKey;
          if (accountChanged) {
            this.keyword = '';
            this.activeStatus = 'all';
            this.line = 'all';
            this.activeMode = 'orders';
            this.accountKey = accountKey;
          }
          if (center.user) setAuthSession({ user: center.user });
          this.workCenter = productionCenter(center);
          if (this.workCenter) {
            const scopes = this.workCenter.scopes;
            if (scopes.length === 1) this.line = scopes[0];
            else if (!scopes.includes(this.line)) this.line = 'all';
          }
          this.customerMode = center.role === 'customer';
        } catch (error) {
          if (version === this.loadVersion) {
            this.identityError = error.msg || '身份加载失败';
          }
          return;
        }
      }
      this.updatePermissions();
      this.roleReady = true;
      if (this.applyStoredKeyword()) return;

      if (this.activeMode === 'inventory') {
        this.reloadInventory();
        return;
      }
      if (this.workCenter) return this.reload();
      this.syncOrdersForPermission();
    },
    updatePermissions() {
      this.permissions = this.customerMode ? {canQuery: true, canEdit: false} : getOrderPermissions(getAuthState());
      if (!this.permissions.canEdit && this.activeMode === 'inventory') {
        this.activeMode = 'orders';
      }
    },
    async ensureAuthState() {
      const authState = getAuthState();
      if (authState.token && (!authState.ready || !authState.user)) {
        try {
          await refreshCurrentUser();
        } catch (error) {
          // 401 token cleanup is handled in the auth store.
        }
      }
      this.updatePermissions();
      return getAuthState();
    },
    applyStoredKeyword() {
      if (typeof uni === 'undefined' || typeof uni.getStorageSync !== 'function') return false;
      const stored = cleanText(uni.getStorageSync(ORDERFLOW_KEYWORD));
      if (!stored) return false;
      if (typeof uni.removeStorageSync === 'function') {
        uni.removeStorageSync(ORDERFLOW_KEYWORD);
      }
      this.activeMode = 'orders';
      this.keyword = stored;
      this.activeStatus = 'all';
      return this.reload();
    },
    async syncOrdersForPermission() {
      if (this.loading) return;
      const authState = await this.ensureAuthState();
      if (!canRequestOrderList({ authState, keyword: this.keyword })) {
        this.clearOrders();
        return;
      }
      if (canLoadOrdersByDefault(authState) && this.workflows.length === 0) {
        this.reload();
      }
    },
    clearOrders() {
      this.more = false;
      this.workflows = [];
      this.total = 0;
    },
    clearInventory() {
      this.inventoryItems = [];
      this.inventoryGroups = [];
      this.inventoryWarehouses = [];
      this.inventoryTotal = 0;
      this.inventoryTotalQty = '0';
    },
    refreshCurrentView() {
      return this.activeMode === 'inventory' ? this.reloadInventory() : this.reload();
    },
    contact() {
      openCustomerService();
    },
    changeLine(line) {
      if (!this.workCenter || (line !== 'all' && !this.workCenter.scopes.includes(line))) return;
      this.line = line;
      this.activeStatus = 'all';
      return this.reload();
    },
    loadMore() {
      if (!this.loading && this.more) return this.reload(this.page + 1);
    },
    rollback(job) {
      return this.advance(job, true);
    },
    async confirmRollback(title) {
      const result = await uni.showModal({
        title, content: '确认将此工单退回上一步？', confirmText: '确认撤回', confirmColor: '#18181b',
      });
      return result.confirm;
    },
    async advance(job, undo = false) {
      if (!this.workCenter?.scopes.includes(job.line) || this.updatingOrderId || !(undo ? job.rollback : job.action)) return;
      const action = actionRequest(job, undo);
      if (!action) return;
      this.updatingOrderId = job.key;
      try {
        if (undo && !(await this.confirmRollback(job.rollback))) return;
        if (!this.workCenter?.scopes.includes(job.line)) return;
        await request(action.url, { method: 'POST', data: action.data });
        uni.showToast({title:'进度已更新'});
      } catch (error) {
        uni.showToast({title:error.msg || '更新失败',icon:'none'});
      } finally {
        this.updatingOrderId = '';
      }
      if (this.workCenter) await this.reload(1);
    },
    async loadProduction(page, sequence) {
      this.loading = page === 1;
      const {line, keyword, activeStatus: phase} = this;
      try {
        const result = await request('/api/mini/workorders/summary', {data:{line, keyword, phase, page}});
        if (this.sequence !== sequence) return;
        const jobs = result.items.map(row => progressCard(row, true));
        this.workflows = page === 1 ? jobs : this.workflows.concat(jobs);
        this.total = result.total ?? this.workflows.length;
        this.page = page;
        this.more = result.more;
      } catch (error) {
        if (this.sequence !== sequence) return;
        if (page === 1) this.clearOrders();
        uni.showToast({title:error.msg || '工单加载失败',icon:'none'});
      } finally {
        if (this.sequence === sequence) this.loading = false;
      }
    },
    async reload(page = 1) {
      const sequence = ++this.sequence;
      if (this.workCenter) return this.loadProduction(page, sequence);
      const version = this.loadVersion;
      const authState = await this.ensureAuthState();
      const keyword = cleanText(this.keyword);
      this.searched = Boolean(cleanText(this.keyword));

      if (!canRequestOrderList({ authState, keyword })) {
        this.clearOrders();
        this.loading = false;
        return Promise.resolve();
      }

      this.loading = true;
      try {
        const data = await getOrderFlow({
          page,
          page_size: 30,
          keyword,
          status: this.activeStatus === 'all' ? 'all' : this.activeStatus,
        }, this.permissions.canEdit);
        if (version !== this.loadVersion || sequence !== this.sequence) return;
        const sourceWorkflows = data.workflows || data.workflow_orders || data.list || [];
        const matches = this.customerMode
          ? sourceWorkflows.map(row => row.lines?.length ? progressCard(row) : row)
          : filterWorkflowOrdersByStatus(sourceWorkflows, this.activeStatus);
        this.workflows = sortWorkflowOrdersByProgress(page === 1 ? matches : this.workflows.concat(matches));
        this.total = data.workflow_total ?? this.workflows.length;
        this.page = page;
        this.more = page * 30 < Number(data.workflow_total || 0);
      } catch (error) {
        if (version !== this.loadVersion || sequence !== this.sequence) return;
        this.clearOrders();
        uni.showToast({ title: error.msg || '订单加载失败', icon: 'none' });
      } finally {
        if (sequence === this.sequence) this.loading = false;
      }
      return Promise.resolve();
    },
    handleSearch(value) {
      if (this.activeMode === 'inventory') {
        this.inventoryKeyword = cleanText(value);
        return this.reloadInventory();
      }
      const nextKeyword = cleanText(value);
      this.keyword = nextKeyword;
      return this.reload();
    },
    async handleModeChange(value) {
      if (value === 'designs') {
        if (this.canManageDesignOrders) {
          navigateToPage(PAGE_ROUTES.designOrders);
          return;
        }
        if (this.canViewCustomerDesignOrders) {
          navigateToPage(PAGE_ROUTES.customerDesigns);
          return;
        }
        uni.showToast({ title: '当前账号暂不支持查看设计稿', icon: 'none' });
        return;
      }
      const nextMode = value === 'inventory' ? 'inventory' : 'orders';
      if (nextMode === 'inventory' && !this.canViewInventory) {
        uni.showToast({ title: '当前账号不能查看库存', icon: 'none' });
        return;
      }
      if (this.activeMode === nextMode) return;
      this.activeMode = nextMode;
      if (nextMode === 'inventory' && !this.inventoryGroups.length) {
        await this.reloadInventory();
      } else if (nextMode === 'orders') {
        if (this.workCenter) {
          this.activeStatus = 'all';
          return this.reload();
        }
        await this.syncOrdersForPermission();
      }
    },
    async reloadInventory() {
      const sequence = ++this.inventorySequence;
      await this.ensureAuthState();
      if (!this.canViewInventory) {
        this.clearInventory();
        this.inventoryLoading = false;
        return Promise.resolve();
      }
      const keyword = cleanText(this.inventoryKeyword);
      this.inventorySearched = Boolean(keyword);
      this.inventoryLoading = true;
      try {
        const data = await getMiniInventoryList({
          page: 1,
          page_size: 30,
          keyword,
        });
        if (sequence !== this.inventorySequence) return;
        this.inventoryItems = data.items || [];
        this.inventoryGroups = data.groups || [];
        this.inventoryWarehouses = data.warehouses || [];
        this.inventoryTotal = Number(data.total_items || this.inventoryGroups.length || this.inventoryItems.length || 0);
        this.inventoryTotalQty = String(data.total_qty || '0');
      } catch (error) {
        if (sequence !== this.inventorySequence) return;
        this.clearInventory();
        uni.showToast({ title: error.msg || '库存加载失败', icon: 'none' });
      } finally {
        if (sequence === this.inventorySequence) this.inventoryLoading = false;
      }
      return Promise.resolve();
    },
    handleStatusChange(value) {
      this.activeStatus = value || 'all';
      return this.reload();
    },
    handleOrderTap(order) {
      if (order.line === 'tea' && order.fields) {
        return uni.showModal({
          title: '包茶工单',
          content: order.fields.map(field => field.label + '  ' + field.value).join('\n'),
          showCancel: false,
        });
      }
      const image = getDesignImage(order);
      if (!image) {
        uni.showToast({ title: '暂无设计稿', icon: 'none' });
        return;
      }
      uni.previewImage({ urls: [image], current: image });
    },
    updateLocalWorkflow(order, action) {
      const id = getOrderId(order);
      if (!id) return;
      this.workflows = updateWorkflowOrderInPlace(this.workflows, order, action);
      this.total = this.workflows.length;
    },
    async handleWorkflowAction(order, action) {
      if (!this.permissions.canEdit) {
        uni.showToast({ title: '当前账号不能编辑', icon: 'none' });
        return;
      }
      const id = getOrderId(order);
      if (!id) {
        uni.showToast({ title: '缺少订单ID', icon: 'none' });
        return;
      }

      if (action.endsWith('_cancel') && !(await this.confirmRollback(
        action === 'make_cancel' ? '取消制作完成' : '取消完成'
      ))) return;
      this.updatingOrderId = id;
      this.updatingAction = action;
      if (typeof uni.showLoading === 'function') {
        uni.showLoading({ title: actionLoadingText(action), mask: true });
      }
      try {
        await completeWorkflowOrderAction(order, action);
        this.updateLocalWorkflow(order, action);
        if (typeof uni.hideLoading === 'function') uni.hideLoading();
        uni.showToast({ title: actionSuccessText(action), icon: 'success' });
      } catch (error) {
        if (typeof uni.hideLoading === 'function') uni.hideLoading();
        uni.showToast({ title: error.msg || '订单状态更新失败', icon: 'none' });
      } finally {
        this.updatingOrderId = '';
        this.updatingAction = '';
      }
    },
    handleMakeDone(order) {
      return this.handleWorkflowAction(order, 'make_done');
    },
    handleDeliveryDone(order) {
      return this.handleWorkflowAction(order, 'delivery_done');
    },
    handleCancelMake(order) {
      return this.handleWorkflowAction(order, 'make_cancel');
    },
    handleCancelDelivery(order) {
      return this.handleWorkflowAction(order, 'delivery_cancel');
    },
    handleEdit(order) {
      if (!this.permissions.canEdit) {
        uni.showToast({ title: '当前账号不能编辑', icon: 'none' });
        return;
      }
      this.editingOrder = order;
      this.editForm = buildWorkflowOrderEditForm(order);
    },
    closeEdit() {
      if (this.savingEdit) return;
      this.editingOrder = null;
      this.editForm = buildWorkflowOrderEditForm();
    },
    handleScreenPrintChange(event) {
      this.editForm = {
        ...this.editForm,
        is_screen_print: Boolean(event?.detail?.value),
      };
    },
    async submitEdit() {
      const payload = buildWorkflowOrderSavePayload(this.editForm);
      if (!payload.customer_name) {
        uni.showToast({ title: '请输入客户名称', icon: 'none' });
        return;
      }
      if (!payload.goods_name) {
        uni.showToast({ title: '请输入商品名称', icon: 'none' });
        return;
      }
      if (!payload.order_quantity) {
        uni.showToast({ title: '请输入订单数量', icon: 'none' });
        return;
      }

      this.savingEdit = true;
      if (typeof uni.showLoading === 'function') {
        uni.showLoading({ title: '保存订单', mask: true });
      }
      try {
        await saveWorkflowOrder(payload);
        this.workflows = updateWorkflowOrderFromEditForm(this.workflows, this.editingOrder, payload);
        this.total = this.workflows.length;
        if (typeof uni.hideLoading === 'function') uni.hideLoading();
        this.editingOrder = null;
        this.editForm = buildWorkflowOrderEditForm();
        uni.showToast({ title: '订单已保存', icon: 'success' });
      } catch (error) {
        if (typeof uni.hideLoading === 'function') uni.hideLoading();
        uni.showToast({ title: error.msg || '订单保存失败', icon: 'none' });
      } finally {
        this.savingEdit = false;
      }
    },
  },
};
</script>

<style scoped>
.role-retry {
  padding: 200rpx 32rpx;
  text-align: center;
  color: #c9352b;
}
.orderflow-page {
  min-height: 100vh;
  background: var(--sj-page);
}

.orderflow-inventory,
.orderflow-inventory__skeleton {
  display: grid;
  gap: 12px;
}

.orderflow-inventory__summary {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
  padding: 2px 2px 0;
}

.orderflow-inventory__title {
  color: #18181b;
  font-size: 17px;
  line-height: 24px;
  font-weight: 800;
}

.orderflow-inventory__count {
  color: #71717a;
  font-size: 12px;
  line-height: 18px;
  font-weight: 600;
}

.orderflow-inventory__empty {
  box-sizing: border-box;
  min-height: 360px;
  display: grid;
  place-items: center;
  justify-items: center;
  gap: 8px;
  padding: 48px 22px;
  border-radius: 14px;
  background: #ffffff;
  box-shadow: 0 0 0 1px rgba(24, 24, 27, 0.08);
  text-align: center;
}

.orderflow-inventory__empty-mark {
  width: 44px;
  height: 44px;
  display: grid;
  place-items: center;
  border-radius: 999px;
  background: #f4f4f5;
  color: #71717a;
  font-size: 22px;
  line-height: 1;
  font-weight: 800;
}

.orderflow-inventory__empty-title {
  color: #18181b;
  font-size: 16px;
  line-height: 24px;
  font-weight: 800;
}

.orderflow-inventory__empty-text {
  color: #71717a;
  font-size: 12px;
  line-height: 18px;
  font-weight: 600;
}

.orderflow-inventory__skeleton-card {
  height: 148px;
  border-radius: 14px;
  background: linear-gradient(110deg, #ffffff 8%, #ececef 18%, #ffffff 33%);
  background-size: 200% 100%;
  box-shadow: 0 0 0 1px rgba(24, 24, 27, 0.08);
  animation: orderflow-inventory-skeleton 1.15s ease-in-out infinite;
}

@keyframes orderflow-inventory-skeleton {
  0% { background-position: 100% 0; }
  100% { background-position: -100% 0; }
}

.orderflow-editor {
  position: fixed;
  inset: 0;
  z-index: 10000;
  display: flex;
  align-items: flex-end;
  justify-content: center;
}

.orderflow-editor__mask {
  position: absolute;
  inset: 0;
  background: rgba(24, 24, 27, 0.38);
}

.orderflow-editor__sheet {
  position: relative;
  box-sizing: border-box;
  width: 100%;
  height: 78vh;
  max-height: calc(100vh - 96rpx);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 28rpx 28rpx calc(24rpx + env(safe-area-inset-bottom));
  border-radius: 32rpx 32rpx 0 0;
  background: #ffffff;
  box-shadow: 0 -12rpx 36rpx rgba(24, 24, 27, 0.16);
}

.orderflow-editor__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 24rpx;
  padding-bottom: 22rpx;
}

.orderflow-editor__title,
.orderflow-editor__subtitle,
.orderflow-editor__label,
.orderflow-editor__hint {
  display: block;
  font-family: "PingFang SC", "Microsoft YaHei UI", "Microsoft YaHei", system-ui, sans-serif;
}

.orderflow-editor__title {
  color: #18181b;
  font-size: 34rpx;
  line-height: 48rpx;
  font-weight: 800;
}

.orderflow-editor__subtitle,
.orderflow-editor__hint {
  color: #71717a;
  font-size: 24rpx;
  line-height: 34rpx;
  font-weight: 500;
}

.orderflow-editor__close,
.orderflow-editor__secondary,
.orderflow-editor__primary {
  box-sizing: border-box;
  height: 72rpx;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin: 0;
  border-radius: 999rpx;
  font-family: inherit;
  font-size: 28rpx;
  line-height: 40rpx;
  font-weight: 700;
}

.orderflow-editor__close {
  flex: 0 0 auto;
  min-width: 112rpx;
  border: 1rpx solid #e4e4e7;
  background: #ffffff;
  color: #18181b;
}

.orderflow-editor__body {
  flex: 1 1 auto;
  min-height: 0;
  height: 0;
  padding-bottom: 12rpx;
}

.orderflow-editor__field {
  display: grid;
  gap: 12rpx;
  margin-bottom: 20rpx;
}

.orderflow-editor__label {
  color: #18181b;
  font-size: 26rpx;
  line-height: 38rpx;
  font-weight: 700;
}

.orderflow-editor__input,
.orderflow-editor__textarea {
  box-sizing: border-box;
  width: 100%;
  border: 1rpx solid #e4e4e7;
  border-radius: 18rpx;
  background: #ffffff;
  color: #18181b;
  font-family: inherit;
  font-size: 28rpx;
  font-weight: 600;
}

.orderflow-editor__input {
  height: 82rpx;
  padding: 0 22rpx;
}

.orderflow-editor__textarea {
  min-height: 104rpx;
  padding: 20rpx 22rpx;
  line-height: 40rpx;
}

.orderflow-editor__switch-row {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24rpx;
  margin-bottom: 20rpx;
  padding: 20rpx 22rpx;
  border: 1rpx solid #e4e4e7;
  border-radius: 18rpx;
  background: #fafafa;
}

.orderflow-editor__actions {
  flex: 0 0 auto;
  display: grid;
  grid-template-columns: 1fr 1.2fr;
  gap: 18rpx;
  padding-top: 18rpx;
  background: #ffffff;
}

.orderflow-editor__secondary {
  border: 1rpx solid #e4e4e7;
  background: #ffffff;
  color: #18181b;
}

.orderflow-editor__primary {
  border: 1rpx solid #18181b;
  background: #18181b;
  color: #ffffff;
}

.orderflow-editor__primary[disabled],
.orderflow-editor__secondary[disabled] {
  opacity: 0.55;
}
</style>
