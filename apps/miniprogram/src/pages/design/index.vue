<template>
  <view class="desk">
    <view v-if="!allowed" class="empty">{{ staff ? '仅供测试环境的管理员查看' : '请使用管理员账号登录后查看设计单' }}</view>
    <view v-else-if="staff && !connected" class="login">
      <view class="name">员工测试站</view>
      <form @submit="connect">
        <input name="access" password :maxlength="2048" class="access" placeholder="独立测试令牌" />
        <view v-if="error" class="detail revoke">{{ error }}</view>
        <button class="primary" form-type="submit">连接测试站</button>
      </form>
    </view>
    <template v-else>
      <view class="filters">
        <view class="search">
          <view class="lens"></view>
          <input v-model="query" class="keyword" placeholder="搜索客户名、款式、礼盒或单号" confirm-type="search" @confirm="search" />
          <button v-if="query" class="clear" aria-label="清空搜索" @tap="query = ''">×</button>
        </view>
        <view class="tabs">
          <button v-for="tab in tabs" :key="tab.id" class="tab" :class="{ active: status === tab.id }"
            @tap="status = tab.id">{{ tab.name }}</button>
        </view>
        <view v-if="staff" class="line">
          <picker :range="designers" :value="designerIndex" @change="pickDesigner">
            <view class="manage">{{ designers[designerIndex] }} ▾</view>
          </picker>
          <button class="manage exit" @tap="disconnect">断开测试站</button>
        </view>
      </view>
      <view class="summary"><text>{{ total }} 张设计单</text><text>{{ staff ? '员工测试站 · 只读' : '管理员 · 已发布设计稿' }}</text></view>
      <view v-if="error" class="empty">{{ error }}<button class="manage more" @tap="search">重新加载</button></view>
      <view v-else-if="!busy && !orders.length" class="empty">没有匹配的设计单</view>
      <view v-for="order in orders" :key="order.key" class="order">
        <view class="row" @tap="open(order)">
          <image v-if="order.cover" class="cover" :src="order.cover" mode="aspectFit" />
          <view v-else-if="staff" class="cover pending">{{ order.failed ? '暂无预览' : '' }}</view>
          <view v-if="order.batch" class="info">
            <view class="line">
              <text class="name truncate">{{ order.client }}</text>
              <text class="version">{{ order.members.length }} 款套装</text>
            </view>
            <view v-for="member in order.members" :key="member.orderId" class="line product">
              <text class="truncate">{{ member.title }}{{ member.spec }}</text>
              <text class="status">{{ member.status === 'disabled' ? '已停用 · ' : '' }}V{{ member.versionNo }}</text>
            </view>
          </view>
          <view v-else class="info">
            <view class="line"><text class="name truncate">{{ order.client || order.title }}</text><text class="version">V{{ order.version }}</text></view>
            <view v-if="order.client" class="product truncate">{{ order.title }}</view>
            <view v-if="order.spec" class="detail">{{ order.spec }}</view>
            <view class="codes">
              <text v-if="order.code" class="code truncate">{{ order.code }}</text>
              <text v-if="order.code">·</text>
              <view class="number" @tap.stop="copyNumber(order.number)" aria-label="复制设计单号">
                <text class="truncate">{{ order.number }}</text><view class="copy-icon"></view>
              </view>
            </view>
            <view v-if="order.status === 'disabled'" class="detail revoke">已停用</view>
          </view>
        </view>
        <view class="actions footer">
          <text class="owner truncate">{{ order.designer }}</text>
          <button v-if="order.batch" class="manage" :disabled="shareBusy || !order.shareable" @tap="shareBatch(order)">直接分享整组</button>
          <button v-else class="manage" @tap="manage(order)">{{ staff ? '历史版本' : '版本与分享' }}</button>
          <button class="preview" @tap="open(order)">查看预览</button>
        </view>
      </view>
      <view v-if="busy" class="summary">加载中…</view>
      <button v-else-if="orders.length < total && !error" class="manage more" @tap="more">加载更多</button>
      <view v-if="selected" class="scrim" @tap="close" @touchmove.stop.prevent>
        <view class="sheet" @tap.stop>
          <view class="line"><text class="name">{{ selected.title }}</text><button class="clear" aria-label="关闭" @tap="close">×</button></view>
          <view v-if="selected.batch" class="label">{{ selected.members.length }} 款套装 · 分享有效期 {{ days }} 天</view>
          <template v-else>
            <view class="label">历史版本{{ staff ? '' : ' · 选择要分享的版本' }}</view>
            <view v-if="historyMessage" class="detail">{{ historyMessage }}</view>
            <scroll-view scroll-y class="history">
              <view v-for="v in history" :key="v.versionId" class="option" :class="{ chosen: v.versionId === pickedVersion }"
                @tap="pickVersion(v)">
                <view class="info">V{{ v.versionNo }} · {{ v.title }}<view class="detail">{{ v.designer }} · {{ v.publishedAt }}</view></view>
                <text class="status">{{ v.versionId === latest ? '当前版' : '' }}</text>
                <button v-if="!staff" class="preview" @tap.stop="open(selected, v.versionId)">预览</button>
              </view>
            </scroll-view>
          </template>
          <template v-if="!staff">
            <template v-if="!selected.batch">
              <view class="label">分享给客户</view>
              <checkbox-group v-if="companions.length" @change="bundleIds = $event.detail.value">
                <view class="detail">可勾选同一客户的其他当前版合并分享</view>
                <label v-for="o in companions" :key="o.key" class="option">
                  <checkbox :value="o.versionId" />{{ o.title }} · V{{ o.version }}
                </label>
              </checkbox-group>
              <view class="option">
                <view class="duration">
                  <button v-for="n in ttlDays" :key="n" class="period" :class="{ picked: days === n }" @tap="days = n">{{ n }} 天</button>
                </view>
                <button class="primary" :disabled="shareBusy || !pickedVersion || selected.status !== 'published'" @tap="createShare">
                  生成 V{{ pickedNo }} 分享</button>
              </view>
              <view v-if="selected.status !== 'published'" class="detail revoke">设计单已停用，不能创建分享</view>
            </template>
            <view v-if="shareMessage" class="detail">{{ shareMessage }}</view>
            <view v-for="s in shares" :key="s.shareId" class="share">
              <view class="line">
                <text>V{{ s.versionNo || '?' }} · <text :class="'st-' + s.status">{{ s.statusText }}</text>{{ s.confirmedAt ? ' · 已确认定稿' : '' }}{{ claimSummaryText(s) }}</text>
                <text class="detail">{{ s.status === 'revoked' ? s.revoked + ' 撤销' : s.expires + ' 到期' }}</text>
              </view>
              <view v-if="s.status === 'active'" class="actions">
                <button class="revoke" @tap="revoke(s)">撤销分享</button>
                <button v-if="canResetClaim(s)" class="preview" @tap="resetClaim(s)">重置首位</button>
                <template v-if="s.forwardable">
                  <button class="preview" @tap="copy(s)">复制链接</button>
                  <button class="preview" @tap="visit(s)">客户视角</button>
                  <button class="primary" :data-share-id="s.shareId" open-type="share">转发</button>
                </template>
                <text v-else-if="s.revealing" class="detail">正在准备分享链接…</text>
                <template v-else-if="s.revealFailed">
                  <text class="detail">分享口令读取失败</text>
                  <button class="preview" @tap="retryReveal(s)">重试读取</button>
                </template>
                <template v-else-if="!s.recoverable">
                  <text class="detail">历史分享无法找回原口令（旧卡仍有效至到期）</text>
                  <button class="primary" :disabled="shareBusy || selected.status !== 'published'" @tap="reissueLegacy(s)">另签新卡</button>
                </template>
                <button v-else class="preview" @tap="retryReveal(s)">读取链接</button>
              </view>
            </view>
            <button v-if="shares.length < shareTotal" class="manage more" @tap="loadShares(sharePage + 1)">更多分享记录</button>
          </template>
        </view>
      </view>
    </template>
  </view>
</template>

<script>
import { getAuthState } from '../../stores/auth.js';
import { getAuthToken } from '../../api/request.js';
import { openManagedPreview } from '../../utils/design-preview-entry.js';
import { staffBuild, connectStaff, staffSession, staffMessage, staffPublishedTime, validId } from '../../api/design-staff.js';
import { temporaryFiles, checkPng } from '../../utils/design-snapshot.js';
import { DESIGN_STATUS_TABS, SHARE_TTL_DAYS, canManageDesigns, createDesignAdmin, formatTime, shareRow } from '../../api/design-admin.js';
import { designMessage } from '../../api/design-api.js';
import { liveShare, setDesignMenu, shareCard, shareLink } from '../../api/design-share.js';

export default {
  data() {
    return { bundleIds: [], allowed: false, orders: [], current: '', query: '', status: 'all', days: 7,
      staff: staffBuild(), connected: false, busy: false, error: '', page: 0, total: 0, designerIndex: 0,
      designers: ['全部设计师'], history: [], historyMessage: '', latest: '', pickedVersion: '',
      shares: [], shareTotal: 0, sharePage: 0, shareMessage: '', shareBusy: false,
      ttlDays: SHARE_TTL_DAYS, tabs: DESIGN_STATUS_TABS };
  },
  computed: {
    companions() {
      const id = this.selected?.customerId;
      return id ? this.orders.flatMap(o => o.batch ? o.members.map(m => ({
        ...m, key: m.orderId, version: m.versionNo,
      })) : [o]).filter(o => o.customerId === id && o.key !== this.current && o.status === 'published') : [];
    },
    menuShare() {
      if (!this.allowed || this.staff || !this.selected || this.shareBusy) return;
      const scope = JSON.stringify([this.pickedVersion, ...this.bundleIds]);
      return this.shares.find(s => s.forwardable && this.tokens.get(s.shareId)?.scope === scope
        && liveShare(s, this.tokens.get(s.shareId)?.token));
    },
    selected() { return this.orders.find(o => o.key === this.current); },
    pickedNo() { return this.history.find(v => v.versionId === this.pickedVersion)?.versionNo || ''; },
  },
  watch: {
    menuShare(share) { if (this.shown) setDesignMenu(!!share); },
    query() { this.deferSearch(350); },
    status() { this.deferSearch(0); },
  },
  created() {
    // Plain share tokens exist only in memory on this page, never in page data, storage or logs.
    this.tokens = new Map();
    this.sheetSeq = 0;
  },
  onLoad() {
    setDesignMenu(false);
  },
  onHide() { this.shown = false; },
  onShow() {
    this.shown = true;
    setDesignMenu(!!this.menuShare);
    if (this.staff) {
      this.allowed = true;
      if (this.connected && !staffSession()) this.disconnect();
      return;
    }
    const state = getAuthState();
    const token = state.token || getAuthToken();
    const user = state.user;
    // The server re-checks the admin flag on every call; an unloaded profile defers to it.
    this.allowed = !!token && (!user || canManageDesigns(token, user));
    if (!this.allowed) return this.reset();
    if (!this.admin) {
      this.admin = createDesignAdmin();
      this.search();
    }
  },
  onUnload() {
    if (this.staff) this.disconnect();
    this.admin?.close();
    this.tokens.clear();
  },
  onReachBottom() { if (!this.error) this.more(); },
  onShareAppMessage(event) {
    const share = event?.from === 'menu' ? this.menuShare
      : this.shares.find(s => s.shareId === event?.target?.dataset?.shareId);
    const token = this.allowed && !this.staff && this.selected && this.tokens.get(share?.shareId)?.token;
    return shareCard({ title: this.selected?.title, token, share });
  },
  methods: {
    client() { return this.staff ? staffSession() : this.admin; },
    ready() { return this.staff ? this.connected : this.allowed && !!this.admin; },
    message(e) { return this.staff ? staffMessage(e) : designMessage(e); },
    connect(event) {
      if (!this.staff || !this.allowed) return;
      try {
        connectStaff(event.detail.value.access || '');
        this.connected = true;
        this.search();
      } catch (e) { this.error = staffMessage(e); }
    },
    disconnect() {
      this.connected = false;
      staffSession()?.close();
      this.reset();
    },
    reset() {
      clearTimeout(this.debounce);
      this.requestId = null;
      this.sheetSeq = (this.sheetSeq || 0) + 1;
      this.files?.dispose();
      this.admin?.close();
      this.admin = null;
      this.tokens.clear();
      Object.assign(this, { orders: [], current: '', history: [], designers: ['全部设计师'], designerIndex: 0,
        total: 0, query: '', status: 'all', error: '', busy: false, shares: [], shareTotal: 0 });
    },
    failure(err) {
      if (this.staff && !staffSession()) this.disconnect();
      this.error = this.message(err);
    },
    deferSearch(delay) {
      if (!this.ready()) return;
      clearTimeout(this.debounce);
      this.debounce = setTimeout(() => this.search(), delay);
    },
    pickDesigner(e) {
      this.designerIndex = Number(e.detail.value);
      this.search();
    },
    search() {
      if (!this.ready()) return;
      clearTimeout(this.debounce);
      this.fetchPage(1);
    },
    more() {
      if (this.ready() && !this.busy && this.orders.length < this.total) this.fetchPage(this.page + 1);
    },
    async fetchPage(page) {
      const client = this.client(), id = this.requestId = {};
      this.busy = true;
      this.error = '';
      try {
        if (page === 1) {
          this.orders = [];
          this.total = 0;
          this.files?.dispose();
          this.files = this.staff ? temporaryFiles() : null;
        }
        const designer = this.staff && this.designerIndex ? this.designers[this.designerIndex] : '';
        const data = this.staff
          ? await client.list({ keyword: this.query.trim(), status: this.status, page, designer })
          : await client.list({ keyword: this.query, status: this.status, page });
        if (this.requestId !== id) return;
        if (!Array.isArray(data.items) || !data.items.every(o => validId(o.orderId) && validId(o.versionId))) throw Error();
        if (this.staff) {
          const names = (data.designers || []).map(d => typeof d === 'string' ? d : d?.name).filter(Boolean);
          this.designers = ['全部设计师', ...new Set([designer, ...names].filter(Boolean))];
          this.designerIndex = designer ? this.designers.indexOf(designer) : 0;
        }
        this.page = page;
        this.total = data.total;
        const size = item => item.isCustom2d && Array.isArray(item.dimensions) ? item.dimensions.join(' × ') + ' mm' : '';
        this.orders.push(...data.items.map(o => ({ key: o.orderId, customerId: o.customerId, versionId: o.versionId, number: o.orderNo, title: o.members?.length > 1 ? o.members.map(m => m.title).join('、') : o.title, version: o.versionNo,
          code: o.productCode || o.boxLabel, client: (o.customer?.name || (typeof o.customer === 'string' ? o.customer : '')).trim(), designer: o.designer?.name || o.designer,
          batch: !this.staff && o.members?.length > 1, spec: size(o), versionIds: o.versionIds,
          members: o.members?.map(m => ({ ...m, spec: size(m) ? ' · ' + size(m) : '' })),
          shareable: o.members?.every(m => m.status === 'published'), status: o.status, cover: this.staff ? '' : o.coverUrl, failed: false })));
        if (this.staff) await this.thumbnails(client, data.items, id);
      } catch (e) { if (this.requestId === id) this.failure(e); }
      finally { if (this.requestId === id) this.busy = false; }
    },
    async thumbnails(client, items, id) {
      const queue = items.slice();
      const worker = async () => {
        while (queue.length && this.requestId === id) {
          const o = queue.shift(), thumb = o.thumbnail;
          const row = this.orders.find(item => item.key === o.orderId);
          try {
            const path = await this.files.save(o.versionId, async () => {
              const bytes = await client.download(o.versionId, thumb?.id || thumb?.resourceId || 'frontFlat', thumb);
              checkPng(bytes, thumb);
              return bytes;
            });
            if (this.requestId === id) row.cover = path;
          } catch (err) {
            if (!client.active) throw err;
            row.failed = true;
          }
        }
      };
      await Promise.all([worker(), worker()]);
    },
    close() { this.sheetSeq = (this.sheetSeq || 0) + 1; this.current = ''; },
    pickVersion(v) {
      if (this.staff) this.open(this.selected, v.versionId);
      else this.pickedVersion = v.versionId;
    },
    claimSummaryText(share) {
      const st = share?.firstClaim?.status;
      if (st === 'authorized') return ' · 首位已授权';
      if (st === 'claimed') return ' · 首位待授权';
      return '';
    },
    canResetClaim(share) {
      return share?.status === 'active' && ['claimed', 'authorized'].includes(share?.firstClaim?.status);
    },
    async manage(order) {
      this.sheetSeq = (this.sheetSeq || 0) + 1;
      this.bundleIds = [];
      this.current = order.key;
      Object.assign(this, { history: [], historyMessage: '加载中…', latest: '', pickedVersion: '',
        shares: [], shareTotal: 0, sharePage: 0, shareMessage: '' });
      const client = this.client();
      if (!this.staff) this.loadShares(1);
      try {
        const { history, manifest } = await client.detail({ orderId: order.key });
        if (this.current !== order.key || !client.active) return;
        this.latest = this.pickedVersion = manifest.versionId;
        const time = this.staff ? staffPublishedTime : formatTime;
        this.history = history.filter(v => validId(v.versionId)).map(({ versionId, versionNo, designer, publishedAt, title }) =>
          ({ versionId, versionNo, designer, publishedAt: time(publishedAt), title }));
        this.historyMessage = this.history.length ? '' : '暂无版本';
        this.relabelShares();
      } catch (e) {
        if (this.staff && !staffSession()) this.failure(e);
        else if (this.current === order.key) this.historyMessage = this.message(e);
      }
    },
    versionNumbers() { return Object.fromEntries(this.history.map(v => [v.versionId, v.versionNo])); },
    relabelShares() {
      const versions = this.versionNumbers();
      this.shares = this.shares.map(s => ({ ...s, versionNo: versions[s.versionId] || s.versionNo }));
    },
    async prefetchShares(orderId, rows, seq) {
      const client = this.admin;
      if (!client || typeof client.revealShare !== 'function') return;
      const targets = rows.filter(s => s.status === 'active' && s.recoverable && !this.tokens.has(s.shareId));
      await Promise.all(targets.map(s => this.revealOneShare(orderId, s, seq)));
    },
    async revealOneShare(orderId, share, seq) {
      const client = this.admin;
      if (!client || typeof client.revealShare !== 'function') return;
      this.shares = this.shares.map(row => row.shareId === share.shareId
        ? { ...row, revealing: true, revealFailed: false } : row);
      try {
        const revealed = await client.revealShare(orderId, share.shareId);
        if (seq !== this.sheetSeq || this.current !== orderId || !client.active) return;
        const versions = Array.isArray(revealed.versionIds) && revealed.versionIds.length
          ? revealed.versionIds : [revealed.versionId || share.versionId];
        this.remember(revealed, versions);
        this.shares = this.shares.map(row => row.shareId === share.shareId
          ? { ...row, forwardable: row.status === 'active' && this.tokens.has(row.shareId),
              revealing: false, revealFailed: false, recoverable: true,
              coverUrl: revealed.coverUrl || row.coverUrl } : row);
      } catch (e) {
        if (seq !== this.sheetSeq || this.current !== orderId) return;
        if (e?.code === 'LEGACY_TOKEN_UNRECOVERABLE') {
          this.shares = this.shares.map(row => row.shareId === share.shareId
            ? { ...row, recoverable: false, revealing: false, revealFailed: false, forwardable: false } : row);
        } else if (['SHARE_REVOKED', 'SHARE_EXPIRED', 'SHARE_DISABLED'].includes(e?.code)) {
          this.tokens.delete(share.shareId);
          const nextStatus = e.code === 'SHARE_REVOKED' ? 'revoked' : e.code === 'SHARE_EXPIRED' ? 'expired' : 'disabled';
          this.shares = this.shares.map(row => row.shareId === share.shareId
            ? { ...row, status: nextStatus, statusText: nextStatus === 'revoked' ? '已撤销' : nextStatus === 'expired' ? '已过期' : '已停用',
                revealing: false, revealFailed: false, forwardable: false } : row);
        } else {
          this.shares = this.shares.map(row => row.shareId === share.shareId
            ? { ...row, revealing: false, revealFailed: true } : row);
        }
      }
    },
    retryReveal(share) {
      if (!this.current || !this.admin) return;
      return this.revealOneShare(this.current, share, this.sheetSeq);
    },
    reissueLegacy(share) {
      if (!share || this.shareBusy) return;
      if (share.versionId) this.pickedVersion = share.versionId;
      return this.createShare();
    },
    resetClaim(share) {
      const key = this.current;
      if (!key || !this.admin || typeof this.admin.resetShareClaim !== 'function') return;
      uni.showModal({
        title: '重置首位授权名额？',
        content: '重置后，下一位点开该分享的外部微信将成为新的首位点开者并可一键授权（不影响已绑定的客户账号）。',
        success: async ({ confirm }) => {
          if (!confirm || key !== this.current || !this.admin) return;
          try {
            const result = await this.admin.resetShareClaim(key, share.shareId);
            this.shares = this.shares.map(s => s.shareId === share.shareId
              ? { ...s, firstClaim: result.firstClaim || { status: 'unclaimed', resetCount: 1 } } : s);
            uni.showToast({ title: '已重置首位名额', icon: 'none' });
          } catch (e) { uni.showToast({ title: designMessage(e), icon: 'none' }); }
        },
      });
    },
    async loadShares(page) {
      const key = this.current, client = this.admin, seq = this.sheetSeq;
      if (!client || !key) return;
      this.shareMessage = page === 1 ? '正在读取分享记录…' : '';
      try {
        const data = await client.listShares(key, { page });
        if (this.current !== key || seq !== this.sheetSeq) return;
        for (const item of data.items || []) {
          if (item.status !== 'active') this.tokens.delete(item.shareId);
        }
        const canReveal = typeof client.revealShare === 'function';
        const rows = (data.items || []).filter(s => validId(s.shareId))
          .map(s => shareRow(s, {
            versions: this.versionNumbers(),
            tokens: this.tokens,
            revealing: canReveal && s.status === 'active' && Boolean(s.recoverable) && !this.tokens.has(s.shareId),
          }));
        this.shares = page === 1 ? rows : [...this.shares, ...rows.filter(r => !this.shares.some(s => s.shareId === r.shareId))];
        this.shareTotal = data.total || 0;
        this.sharePage = page;
        this.shareMessage = this.shares.length ? '' : '还没有分享记录';
        if (canReveal) this.prefetchShares(key, rows, seq);
      } catch (e) { if (this.current === key && seq === this.sheetSeq) this.shareMessage = designMessage(e); }
    },
    async shareBatch(order) {
      if (!order.shareable || this.shareBusy) return;
      this.current = order.key;
      this.history = order.members;
      this.shares = [];
      this.shareTotal = 0;
      this.sharePage = 0;
      this.shareMessage = '正在生成整组分享…';
      this.pickedVersion = order.versionIds[0];
      this.bundleIds = order.versionIds.slice(1);
      await this.createShare();
      if (this.current === order.key) this.loadShares(1);
    },
    remember(share, versions) {
      this.tokens.set(share.shareId, { ...share, scope: JSON.stringify(versions) });
    },
    async createShare() {
      const key = this.current, versionId = this.pickedVersion;
      if (!this.admin || !key || !versionId || this.shareBusy) return;
      const versionIds = [...this.bundleIds];
      this.shareBusy = true;
      try {
        const share = await this.admin.createShare(key, { versionId, versionIds,
          wholeBatch: this.selected.batch, ttlSeconds: this.days * 86400 });
        if (!this.admin?.active) return;
        this.remember(share, [versionId, ...versionIds]);
        if (this.current !== key) return;
        this.shares = [shareRow(share, { versions: this.versionNumbers(), tokens: this.tokens }),
          ...this.shares.filter(s => s.shareId !== share.shareId)];
        this.shareTotal++;
        this.shareMessage = '';
        uni.showToast({ title: '分享已生成，可转发给客户', icon: 'none' });
      } catch (e) {
        uni.showToast({ title: designMessage(e), icon: 'none' });
      } finally { this.shareBusy = false; }
    },
    revoke(share) {
      const key = this.current;
      uni.showModal({ title: '撤销这条分享？', content: '撤销后客户将无法再打开该链接，已下载的图片无法收回。',
        success: async ({ confirm }) => {
          if (!confirm || key !== this.current || !this.admin) return;
          try {
            const result = await this.admin.revokeShare(key, share.shareId);
            this.tokens.delete(share.shareId);
            this.shares = this.shares.map(s => s.shareId === share.shareId
              ? { ...s, status: 'revoked', statusText: '已撤销', revoked: formatTime(result.revokedAt), forwardable: false } : s);
            uni.showToast({ title: '分享已撤销', icon: 'none' });
          } catch (e) { uni.showToast({ title: designMessage(e), icon: 'none' }); }
        } });
    },
    liveToken(share) {
      const token = this.tokens.get(share.shareId)?.token;
      if (!token) return '';
      if (!liveShare(share, token)) {
        uni.showToast({ title: '该分享已失效，请重新生成', icon: 'none' });
        return '';
      }
      return token;
    },
    copy(share) {
      const token = this.liveToken(share);
      if (token) uni.setClipboardData({ data: shareLink(token) });
    },
    visit(share) {
      const token = this.liveToken(share);
      if (token) openManagedPreview({ navigateTo: options => uni.navigateTo(options) }, { s: token });
    },
    copyNumber(data) { uni.setClipboardData({ data }); },
    open(order, versionId) {
      if (!this.ready()) return;
      openManagedPreview({ navigateTo: options => uni.navigateTo(options) }, { [this.staff ? 'staff' : 'admin']: '1', orderId: order.key, versionId,
        grants: {
          find: vid => {
            const scope = JSON.stringify(order.batch ? order.versionIds : [vid]);
            return [...this.tokens.values()].reverse().find(g => g.scope === scope && liveShare(g, g.token));
          },
          remember: share => {
            if (!this.admin?.active) return;
            this.remember(share, order.batch ? order.versionIds : [share.versionId]);
            if (this.current === order.key) this.loadShares(1);
          },
        },
        members: order.batch ? order.members.map(({ orderId, versionId }) => ({ orderId, versionId })) : undefined });
    },
  },
};
</script>

<style scoped>
.desk{background:var(--sj-surface);min-height:100vh;color:var(--sj-foreground);padding-bottom:env(safe-area-inset-bottom)}
.filters{background:var(--sj-surface);position:sticky;top:0;padding:12px 16px 0;z-index:1}
.search,.tabs,.summary,.row,.line,.actions,.option{display:flex;align-items:center}
.search{background:var(--sj-surface-subtle);border-radius:7px;height:42px;padding:0 0 0 15px;gap:12px}
.lens{width:12px;height:12px;border:1.5px solid var(--sj-muted);border-radius:50%;position:relative}
.lens::after{content:"";position:absolute;width:6px;height:1.5px;background:var(--sj-muted);bottom:-2px;right:-4px;transform:rotate(45deg)}
.keyword{flex:1;font-size:14px}
.tab,.clear,.manage,.preview,.primary,.revoke{margin:0;background:transparent;border:0;padding:0;line-height:44px;font-size:14px;color:inherit}
.tab::after,.clear::after,.manage::after,.preview::after,.primary::after,.revoke::after{border:0}
.clear{width:44px;color:var(--sj-text-secondary);font-size:24px}
.tab{flex:1;color:var(--sj-text-secondary);line-height:50px;border-radius:0}
.active{font-weight:600;color:var(--sj-foreground);box-shadow:inset 0 -2px var(--sj-foreground)}
.summary,.option,.line{justify-content:space-between}
.summary{font-size:12px;color:var(--sj-muted);padding:18px 16px 10px}
.order{background:var(--sj-surface);margin:0 12px 12px;padding:14px 14px 9px;border-radius:8px;border:1px solid var(--sj-border)}
.row{gap:14px}
.cover{width:30%;max-width:132px;height:85px}
.info{flex:1;min-width:0}
.name{font-weight:600;font-size:17px}
.label{font-size:13px;font-weight:600;padding:14px 0 4px}
.version,.status{flex:none;margin-left:8px}
.version,.number,.status,.detail{font-size:12px;color:var(--sj-muted)}
.detail{margin:7px 0;line-height:18px}
.duration{display:flex;gap:3px}
.period{font-size:13px;width:53px;line-height:40px;background:var(--sj-surface-subtle);padding:0}
.picked{background:var(--sj-foreground);color:var(--sj-surface)}
.chosen{background:var(--sj-surface-subtle)}
.truncate{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.order .name{font-size:19px;line-height:26px;color:var(--sj-heading);font-weight:700}
.version{color:var(--sj-text-secondary);background:var(--sj-surface-subtle);border-radius:6px;line-height:22px;padding:0 8px;font-weight:600}
.product{margin-top:5px;font-size:14px;line-height:21px;color:var(--sj-text-secondary)}
.codes,.number{display:flex;align-items:center;gap:7px;min-width:0}
.codes{margin-top:5px;color:var(--sj-muted);font-size:12px;line-height:24px}
.code{max-width:32%;flex-shrink:0}
.copy-icon,.copy-icon::before{width:9px;height:11px;border:1px solid currentColor;border-radius:2px}
.copy-icon{position:relative;margin:0 4px 3px 0;flex:none}
.copy-icon::before{content:"";position:absolute;top:2px;left:2px;background:var(--sj-surface)}
.order .footer{flex-wrap:nowrap;gap:15px;padding-top:6px;margin-top:8px}
.footer button{flex:none;margin:0;white-space:nowrap;font-weight:500}
.owner{flex:1;color:var(--sj-muted);font-size:13px}
.st-active,.st-published{color:var(--sj-success-foreground)}
.expired,.revoke,.st-expired,.st-revoked,.st-disabled{color:var(--sj-danger-foreground)}
.actions{gap:8px;margin-top:12px;border-top:1px solid var(--sj-border);padding-top:8px;flex-wrap:wrap}
.manage{margin-right:auto;color:var(--sj-text-secondary);font-size:13px}
.preview,.primary{padding:0 12px;line-height:40px;border-radius:6px;box-shadow:inset 0 0 0 1px var(--sj-border);font-size:13px}
.primary{background:var(--sj-foreground);color:var(--sj-surface);box-shadow:none;min-width:68px}
.empty{text-align:center;color:var(--sj-muted);padding:88px 20px;font-size:14px}
.scrim{position:fixed;inset:0;z-index:3;display:flex;align-items:flex-end;background:color-mix(in srgb,var(--sj-heading) 45%,transparent)}
.sheet{background:var(--sj-surface);padding:14px 20px calc(20px + env(safe-area-inset-bottom));width:100%;font-size:15px;box-sizing:border-box;border-radius:12px 12px 0 0;max-height:88vh;overflow:auto}
.option{padding:10px 6px 6px;border-top:1px solid var(--sj-border);gap:8px}
.share{border-top:1px solid var(--sj-border);padding:10px 0 4px;font-size:14px}
.share .actions{border-top:0;margin-top:4px;padding-top:0}
.login{padding:40px 20px;max-width:430px;margin:auto}
.access{height:44px;background:var(--sj-surface);padding:0 12px;border-radius:6px;margin:18px 0}
.history{max-height:36vh}
.exit{margin:0}
.more{margin:auto;display:block}
.pending{background:var(--sj-surface-subtle);text-align:center;font-size:12px;line-height:85px;color:var(--sj-muted)}
.name,.info{overflow-wrap:anywhere}
.version,.status{flex:none;margin-left:6px}
</style>
