<template>
  <view class="proof">
    <view v-if="navHeight" class="proof-nav" :style="{ height: navHeight + 'px', paddingTop: navTop + 'px' }">
      <button v-if="managed" class="proof-back" aria-label="返回设计单管理" @tap="leave">
        <image class="back-icon" src="/static/icons/lucide/model-back.svg" />
      </button>
      <text class="proof-nav-title">设计稿预览</text>
    </view>
    <view v-if="proof && !gone && confirmed" class="receipt">✓ 已确认定稿 · {{ confirmedTime }}{{ termsLabel }}</view>
    <view v-if="isolating" class="proof-stage"></view>
    <view v-else-if="gone" class="proof-stage">
      <view class="notice gone">
        <text class="title">这份分享已失效</text>
        <text class="muted">{{ gone }}</text>
        <button class="action" @tap="leave">{{ managed ? '返回设计单管理' : '关闭预览' }}</button>
      </view>
    </view>
    <view v-else-if="!proof" class="proof-stage">
      <view class="notice">
        <text class="muted">{{ remoteError || '正在读取设计稿' }}</text>
        <button v-if="remoteError" class="action" @tap="resolveRemote">重新读取</button>
      </view>
    </view>
    <DesignSuite v-else-if="styles.length" :styles="styles" :customer-name="customerName" :title="proof.title || '设计稿预览'" :confirmed="confirmed" :has-pouch="hasPouch" :has-custom-box="hasCustomBox"
      :busy="confirming" :error="paperError" :loaded="suiteReady" :internal="mode !== 'share'"
      :versions="mode === 'admin' && history.length > 1 ? versionLabels : []" :version-index="versionIndex"
      :active-tab="suiteTab" :active-style="suiteStyleIndex" @select="loadStyle" @model="openModel"
      @render="openRender" @confirm="confirmVersion" @retry="resolveRemote" @pick-version="pickVersion"
      @tab-change="suiteTab = $event">
      <template v-if="mode === 'admin' && proof">
        <button v-if="canForward" class="banner-btn" open-type="share">转发给客户</button>
        <button v-else-if="prefetchingShare" class="banner-btn" disabled>准备中…</button>
        <button v-else class="banner-btn" :disabled="issuing" @tap="issueShare">{{ issuing ? '生成中…' : '生成分享' }}</button>
      </template>
      <template v-else-if="mode === 'share' && proof && !gone && showAuthButton">
        <view v-if="claimAuthStatus === 'authorized'" class="banner-badge">已授权</view>
        <button v-else class="banner-btn" :disabled="authorizingClaim" @tap="authorizeFirstExternal">
          {{ authorizingClaim ? '授权中…' : '一键授权' }}
        </button>
      </template>
    </DesignSuite>
    <template v-else>
      <view class="legacy-banner">
        <text class="legacy-banner-title">{{ customerName || proof.title || '设计稿预览' }}</text>
        <view class="legacy-banner-actions">
          <template v-if="mode === 'admin' && proof">
            <button v-if="canForward" class="banner-btn" open-type="share">转发给客户</button>
            <button v-else-if="prefetchingShare" class="banner-btn" disabled>准备中…</button>
            <button v-else class="banner-btn" :disabled="issuing" @tap="issueShare">{{ issuing ? '生成中…' : '生成分享' }}</button>
          </template>
          <template v-else-if="mode === 'share' && proof && !gone && showAuthButton">
            <view v-if="claimAuthStatus === 'authorized'" class="banner-badge">已授权</view>
            <button v-else class="banner-btn" :disabled="authorizingClaim" @tap="authorizeFirstExternal">
              {{ authorizingClaim ? '授权中…' : '一键授权' }}
            </button>
          </template>
        </view>
      </view>
      <view class="heading">
        <view>
          <view class="title">{{ proof.displayTitle || proof.title }}</view>
          <picker v-if="mode === 'admin' && history.length > 1" :range="versionLabels" :value="versionIndex" @change="pickVersion">
            <view class="muted version-pick">{{ subtitle }} ▾</view>
          </picker>
          <view v-else class="muted">{{ subtitle }}</view>
        </view>
        <view v-if="!proof.missingFlat && (!proof.studio || proof.render)" class="switch">
          <button class="mode" :class="{ chosen: flat }" @tap="switchView(true)">设计稿</button>
          <button class="mode" :class="{ chosen: !flat }" @tap="switchView(false)">{{ proof.studio ? '效果图' : '3D 预览' }}</button>
        </view>
      </view>
      <view class="proof-stage">
        <sj-three-scene v-if="proof.model && scenePath && size.width" :key="generation" :data-generation="generation"
          class="surface" :src="scenePath" :config="proof.model.config" :sku-key="proof.skuKey"
          :width="size.width" :height="size.height" :display-width="size.displayWidth" :display-height="size.displayHeight"
          :antialias="size.antialias" :postprocessing="postprocessing" :scene-hidden="flat || !visible"
          :active="visible && !flat" :controls-visible="false" :command="command" :openness="0"
          @ready="loaded" @state="state" @loaderror="failed" @colorerror="failed" />
        <view v-if="flat || proof.studio" class="paper" @touchstart="start" @touchmove.stop.prevent="move" @touchend="end" @touchcancel="cancel">
          <view v-if="!board" class="notice">该历史版本缺少完整平面预览图，请在肆界重新发布新版</view>
          <image v-else-if="board.src && !paperError" class="print" :style="paperStyle" :src="board.src" mode="aspectFit" :show-menu-by-longpress="false" @error="paperError = '设计稿显示失败'" />
          <view v-else class="notice"><text class="muted">{{ paperError || '正在读取设计稿' }}</text>
            <button v-if="paperError" class="action" @tap="reloadPaper">重新加载</button>
          </view>
        </view>
        <view v-else-if="error" class="notice">
          <text class="muted">{{ error }}</text>
          <button class="action" @tap="retry">重新加载</button>
          <button class="action" @tap="switchView(true)">查看设计稿</button>
        </view>
        <view v-else-if="!ready" class="notice">
          <image class="loading-art" :src="proof.boards[0].src" mode="aspectFit" />
          <SjModelLoading :text="progress" />
        </view>
      </view>
      <view v-if="proof.missingFlat">
        <view v-if="proof.render" class="caption">仅展示效果图，完整平面预览请在肆界重新发布新版</view>
      </view>
      <view v-else-if="flat" class="toolbar">
        <view class="choices">
          <button v-for="(item,i) in proof.boards" :key="item.id" class="choice"
            :class="{ selected: i === index }" @tap="choose(i)">{{ item.name }}</button>
        </view>
      </view>
      <view v-else-if="proof.studio" class="toolbar">
        <view class="caption">效果仅供参考，颜色与工艺以实物为准</view>
      </view>
      <view v-else class="toolbar">
        <view class="views">
          <button v-for="item in views" :key="item.id" class="preset"
            :class="{ current: preset === item.id }" :disabled="!ready"
            :aria-label="item.name + '视角'" @tap="send('proof-view', item.id)">
            <image class="cube" :src="item.icon" />
            <text>{{ item.name }}</text>
          </button>
        </view>
        <view class="commands">
          <button class="action main" :disabled="!ready" @tap="send(open ? 'close' : 'open')">
            <image class="icon" :src="open ? '/static/icons/lucide/model-box.svg' : '/static/icons/lucide/model-box-open.svg'" />
            {{ open ? '合上礼盒' : '打开礼盒' }}
          </button>
          <button class="action" :disabled="!ready" @tap="send('reset')">
            <image class="icon" src="/static/icons/lucide/model-reset.svg" />重置视角
          </button>
        </view>
        <view class="caption">效果仅供参考，颜色与工艺以实物为准</view>
      </view>
      <view v-if="proof.studio && !proof.render && !proof.missingFlat" class="product-info">
        <image v-if="proof.product.image" :src="proof.product.image" mode="aspectFill"
          @error="proof.product.image = ''" @tap="showPhoto" />
        <view><view>{{ proof.product.title }}</view><text class="muted">高清 2D 平面设计稿</text></view>
      </view>
      <scroll-view v-if="!proof.missingFlat" class="legacy-tips" scroll-y>
        <DesignTerms :has-pouch="hasPouch" :has-custom-box="hasCustomBox" />
      </scroll-view>
      <button v-if="mode === 'share' && !proof.missingFlat" class="action main finalize" :disabled="!!confirmed || confirming || !!paperError || !board.src"
        @tap="confirmVersion">{{ confirmed ? '已确认定稿' : '确认定稿' }}</button>
    </template>
    <DesignConfirm v-if="dialog && proof && !gone && mode === 'share'" :busy="confirming" :version="proof.version"
      :summary="summary" :has-pouch="hasPouch" :has-custom-box="hasCustomBox" @cancel="dialog = false" @submit="submitConfirmation" />
  </view>
</template>

<script>
import DesignConfirm from '../../components/DesignConfirm.vue';
import DesignTerms from '../../components/DesignTerms.vue';
import { specTags, TERMS_VERSION } from '../../utils/design-terms.js';
import DesignSuite from '../../components/DesignSuite.vue';
import { consumePendingSuiteTab, normalizeSuiteTab, suiteStyle, isPouch } from '../../utils/design-suite.js';
import SjModelLoading from '../../components/SjModelLoading.vue';
import { followsDesignManager, previewEntry, previewMode } from '../../utils/design-preview-entry.js';
import { staffBuild, staffSession, staffMessage, failure } from '../../api/design-staff.js';
import { createDesignAdmin, formatTime } from '../../api/design-admin.js';
import { createCustomerDesigns } from '../../api/design-customer.js';
import { createShareViewer, liveShare, setDesignMenu, shareCard } from '../../api/design-share.js';
import { designMessage, isShareGone, designThumbnail } from '../../api/design-api.js';
import { refreshCurrentUser, setAuthSession } from '../../stores/auth.js';
import { designSnapshot } from '../../utils/design-snapshot.js';
import { acquireModelScene } from '../../utils/model-resource.js';
import { buildModelRenderConfig, buildModelRenderRetry } from '../../utils/model-render.js';

const clamp = (x, max) => Math.max(-max, Math.min(x, max));
function gesture(points) {
  const [a, b = a] = points;
  return { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2,
    distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), count: points.length };
}

export default {
  components: { SjModelLoading, DesignSuite, DesignConfirm, DesignTerms },
  data() {
    return { styles: [], suiteReady: false, suiteTab: 'all', suiteStyleIndex: 0, dialog: false,
      customerName: '', confirmedTime: '', termsLabel: '', spec: '', hasPouch: false, hasCustomBox: false, confirming: false, proof: null, flat: true, visible: false, scenePath: '', size: {}, progress: '正在准备礼盒',
      canForward: false, issuing: false, prefetchingShare: false, managed: false, isolating: false, navTop: 0, navHeight: 0,
      showAuthButton: false, claimAuthStatus: '', authorizingClaim: false,
      mode: 'share', remoteError: '', gone: '', paperError: '', history: [], versionId: '',
      command: {}, open: false, ready: false, error: '', generation: 0, postprocessing: true, compatibility: false,
      index: 0, scale: 1, x: 0, y: 0, preset: '',
      views: [['front', '正面'], ['back', '背面'], ['left', '左前'], ['right', '右前'], ['top', '俯视'], ['inside', '内部']]
        .map(([id, name]) => ({ id, name, icon: '/static/icons/lucide/' + (id === 'inside' ? 'model-box-open' : 'proof-' + id) + '.svg' })) };
  },
  computed: {
    confirmed() { return !!this.confirmedTime; },
    summary() {
      if (!this.styles.length) return [this.proof.title, this.spec].filter(Boolean).join(' · ');
      return this.styles.map(s => [s.name, ...s.specs].join(' · ')).join('；');
    },
    board() { return this.proof?.studio && !this.flat ? this.proof.render : this.proof?.boards[this.index]; },
    paperStyle() { return { transform: 'translate(' + this.x + 'px,' + this.y + 'px) scale(' + this.scale + ')' }; },
    subtitle() {
      const p = this.proof || {};
      return [p.label, p.colorName, 'V' + p.version, { staff: '员工测试', admin: '管理员预览', customer: '历史设计稿' }[this.mode]].filter(Boolean).join(' · ');
    },
    versionLabels() { return this.history.map(v => 'V' + v.versionNo + (v.publishedAt ? ' · ' + formatTime(v.publishedAt) : '')); },
    versionIndex() { return Math.max(0, this.history.findIndex(v => v.versionId === this.versionId)); },
  },
  onLoad(params) {
    setDesignMenu(false);
    this.params = params;
    const initialTab = normalizeSuiteTab(params?.tab);
    if (initialTab) this.suiteTab = initialTab;
    if (/^\d+$/.test(params?.style || '')) this.suiteStyleIndex = Number(params.style);
    if (typeof uni.$on === 'function') uni.$on('design-suite:tab', this.applySuiteTab);
    this.measureNav();
    const entry = previewEntry(params, getCurrentPages());
    this.managed = !!entry.managed;
    this.members = entry.members;
    this.grants = entry.grants;
    this.mode = previewMode(params, this.managed, staffBuild());
    if (this.mode === 'admin') this.client = createDesignAdmin();
    if (this.mode === 'customer') this.client = createCustomerDesigns();
    if (this.mode === 'share') this.client = createShareViewer(params.s);
    if (entry.restart) {
      this.isolating = true;
      // Drop any underlying shop routes before resolving the shared proof.
      uni.reLaunch({ url: entry.restart, fail: () => {
        this.isolating = false;
        this.params = { s: 'invalid' };
        this.leave();
      } });
    }
  },
  onShareAppMessage() {
    const share = this.canForward && !this.gone && this.proof && this.grant;
    return shareCard({ title: this.proof?.title, share, token: share?.token });
  },
  onReady() { this.mountedPage = true; if (this.proof) this.measure(); },
  onShow() {
    if (this.grant && !liveShare(this.grant, this.grant.token)) this.updateShare(null);
    setDesignMenu(this.canForward && !this.gone);
    if (typeof wx !== 'undefined' && typeof wx.hideHomeButton === 'function') wx.hideHomeButton({ fail() {} });
    if (this.isolating) return;
    this.visible = true;
    const pendingTab = consumePendingSuiteTab();
    if (pendingTab) this.applySuiteTab(pendingTab);
    const stale = this.mode === 'staff' ? !staffSession()
      : this.mode === 'share' && this.expiresAt > 0 && !this.clockAhead && this.expiresAt * 1000 <= Date.now();
    if (!this.gone && (!this.proof || stale)) this.resolveRemote();
    else this.watchExpiry();
  },
  onHide() { this.visible = false; this.cancel(); clearTimeout(this.expiryTimer); },
  onUnload() {
    if (typeof uni.$off === 'function') uni.$off('design-suite:tab', this.applySuiteTab);
    this.stop();
    this.snapshot?.dispose();
    this.snapshot = null;
    clearTimeout(this.expiryTimer);
    this.client?.close();
  },
  onResize() { this.measureNav(); this.resetPaper(); this.measure(); },
  methods: {
    updateShare(share) {
      this.grant = share;
      this.canForward = liveShare(share, share?.token);
      if (this.visible) setDesignMenu(this.canForward);
    },
    async prefetchAdminShare(id) {
      if (this.mode !== 'admin' || !this.client || !this.params?.orderId || this.canForward) return;
      if (typeof this.client.listShares !== 'function' || typeof this.client.revealShare !== 'function') return;
      const scope = JSON.stringify(this.members ? this.members.map(m => m.versionId) : [this.versionId]);
      this.prefetchingShare = true;
      try {
        const list = await this.client.listShares(this.params.orderId, { page: 1, pageSize: 20 });
        if (this.generation !== id || !this.client.active || this.canForward) return;
        const match = (list?.items || []).find(item => {
          if (item.status !== 'active' || !item.recoverable) return false;
          const itemScope = JSON.stringify(Array.isArray(item.versionIds) && item.versionIds.length
            ? item.versionIds : [item.versionId]);
          return itemScope === scope;
        });
        if (!match) return;
        const grant = await this.client.revealShare(this.params.orderId, match.shareId);
        if (this.generation !== id || !this.client.active || !this.proof) return;
        this.grants?.remember(grant);
        this.updateShare(grant);
      } catch {
        // Silent prefetch failure falls back cleanly to the create-share button.
      } finally {
        if (this.generation === id) this.prefetchingShare = false;
      }
    },
    wechatLoginCode() {
      const host = typeof wx !== 'undefined' && typeof wx.login === 'function'
        ? wx
        : typeof uni !== 'undefined' && typeof uni.login === 'function'
          ? uni
          : null;
      if (!host) return Promise.resolve('');
      return new Promise(resolve => {
        host.login({
          success: res => resolve(String(res?.code || '').trim()),
          fail: () => resolve(''),
        });
      });
    },
    async checkFirstExternalClaim(id) {
      if (this.mode !== 'share' || !this.client || typeof this.client.claim !== 'function') return;
      try {
        const code = await this.wechatLoginCode();
        if (!code || this.generation !== id || !this.client.active) return;
        const res = await this.client.claim(code);
        if (this.generation !== id || !this.client.active) return;
        this.showAuthButton = Boolean(res?.showAuthButton);
        this.claimAuthStatus = String(res?.authStatus || '');
      } catch {
        if (this.generation === id) {
          this.showAuthButton = false;
          this.claimAuthStatus = '';
        }
      }
    },
    async authorizeFirstExternal() {
      if (this.mode !== 'share' || !this.showAuthButton || this.claimAuthStatus === 'authorized' || this.authorizingClaim) return;
      if (!this.client || typeof this.client.authorize !== 'function') return;
      this.authorizingClaim = true;
      try {
        const code = await this.wechatLoginCode();
        if (!code) {
          uni.showToast({ title: '获取微信登录凭证失败，请重试', icon: 'none' });
          return;
        }
        const res = await this.client.authorize(code);
        if (!this.client.active) return;
        if (res?.token || res?.user) {
          setAuthSession({ token: res.token, user: res.user });
          refreshCurrentUser().catch(() => {});
        }
        this.claimAuthStatus = 'authorized';
        uni.showToast({ title: '授权成功，已关联客户账号', icon: 'none' });
      } catch (e) {
        if (e?.code === 'FIRST_CLAIM_REQUIRED') {
          this.showAuthButton = false;
          this.claimAuthStatus = 'locked_other';
        }
        uni.showToast({ title: designMessage(e), icon: 'none' });
      } finally {
        this.authorizingClaim = false;
      }
    },
    async issueShare() {
      if (this.mode !== 'admin' || !this.proof || this.issuing) return;
      const versionId = this.versionId;
      this.issuing = true;
      try {
        const grant = await this.client.createShare(this.params.orderId, {
          versionId, versionIds: this.members?.slice(1).map(m => m.versionId), wholeBatch: !!this.members,
        });
        if (!this.client.active) return;
        this.grants?.remember(grant);
        if (versionId === this.versionId && this.proof) this.updateShare(grant);
      } catch (e) {
        uni.showToast({ title: this.message(e), icon: 'none' });
      } finally { this.issuing = false; }
    },
    applySuiteTab(payload) {
      const tab = normalizeSuiteTab(payload?.tab);
      if (!tab) return;
      this.suiteTab = tab;
      if (!this.members && Number.isInteger(payload?.style) && payload.style >= 0) this.suiteStyleIndex = payload.style;
    },
    message(e) { return this.mode === 'staff' ? staffMessage(e) : designMessage(e); },
    async prepareCustomerForwardShare(id) {
      if (this.mode !== 'customer' || !this.client || !this.params?.orderId || this.canForward) return;
      if (typeof this.client.forwardShare !== 'function') return;
      try {
        const grant = await this.client.forwardShare(this.params.orderId, this.versionId);
        if (this.generation !== id || !this.client.active || !this.proof) return;
        this.updateShare(grant);
      } catch {
        // Keep forwarding disabled if issuing the read-only customer forward token fails.
      }
    },
    extractCustomerName(data) {
      const raw = data?.customerName || data?.order?.customerName || data?.order?.customer?.name
        || (typeof data?.order?.customer === 'string' ? data.order.customer : '');
      return typeof raw === 'string' ? raw.trim() : '';
    },
    async source() {
      if (this.mode === 'staff') {
        const client = staffSession();
        if (!client) throw Object.assign(failure('LOGIN_REQUIRED'), { msg: '请返回设计单管理重新连接测试站' });
        const data = await client.detail(this.params);
        return { customerName: this.extractCustomerName(data), manifest: data.manifest, styles: data.styles, viewer: client, viewerFor: () => client, history: data.history || [] };
      }
      if (this.mode === 'admin' || this.mode === 'customer') {
        if (this.mode === 'admin' && this.members) {
          const data = await this.client.batchDetail(this.members);
          return { ...data, customerName: this.extractCustomerName(data) };
        }
        const data = await this.client.detail({ orderId: this.params.orderId, versionId: this.params.versionId || undefined });
        return {
          customerName: this.extractCustomerName(data),
          manifest: data.manifest,
          styles: data.styles,
          viewer: this.client.viewer(data),
          viewerFor: item => this.client.viewer({ order: data.order, manifest: item }),
          history: this.mode === 'admin' ? data.history || [] : [],
        };
      }
      const data = await this.client.resolve();
      this.expiresAt = data.expiresAt ? Number(data.expiresAt) : 0;
      this.clockAhead = this.expiresAt > 0 && this.expiresAt * 1000 <= Date.now();
      return {
        customerName: this.extractCustomerName(data),
        grant: {
          status: 'active',
          token: this.params.s,
          expiresAt: data.expiresAt ?? null,
          isPermanent: Boolean(data.isPermanent || data.expiresAt == null),
          coverUrl: data.coverUrl,
        },
        styles: data.styles,
        manifest: data.manifest,
        viewer: this.client.viewer(data),
        viewerFor: item => this.client.viewer({ manifest: item }),
      };
    },
    async openRender(version) {
      const id = this.generation;
      try {
        const src = await this.suiteFiles.get(version).render();
        if (id === this.generation) uni.previewImage({ urls: [src] });
      } catch (e) {
        if (id !== this.generation) return;
        if (this.lost(e)) this.gone = designMessage(e);
        else uni.showToast({ title: this.message(e), icon: 'none' });
      }
    },
    async openModel(style) {
      if (!this.styles[style]?.models?.length) return;
      if (this.mode === 'share') {
        uni.navigateTo({ url: '/pages/design/model?s=' + encodeURIComponent(this.params.s) + '&style=' + style });
        return;
      }
      if (this.mode === 'admin' || this.mode === 'customer') {
        if (this.openingModel) return;
        this.openingModel = true;
        try {
          const member = this.members?.[style];
          const { token } = member
            ? await this.client.previewToken(member.orderId, member.versionId)
            : await this.client.previewToken(this.params.orderId, this.versionId);
          if (member) style = 0;
          uni.navigateTo({ url: '/pages/design/model?p=' + encodeURIComponent(token) + '&style=' + style });
        } catch (e) {
          uni.showToast({ title: this.message(e), icon: 'none' });
        } finally {
          this.openingModel = false;
        }
        return;
      }
      uni.showToast({ title: '当前测试模式暂不支持 3D 立体预览', icon: 'none' });
    },
    async loadStyle(index) {
      const id = this.generation;
      const style = this.styles[index];
      if (this.members) this.proof = this.suiteFiles.get(this.members[index].versionId).proof;
      const faces = [...style.tiles, ...style.pouches.flatMap(p => p.columns.flatMap(c => c.images))];
      try {
        await Promise.all(faces.map(async f => {
          const snapshot = this.suiteFiles.get(f.version);
          f.original = await snapshot.flat(snapshot.proof.boards.findIndex(b => b.id === f.key));
          f.src = designThumbnail(f.original);
        }));
        if (this.generation !== id) return;
        this.reviewed.add(index);
        this.suiteReady = this.reviewed.size === this.styles.length;
      } catch (e) {
        if (this.generation !== id) return;
        if (this.lost(e)) this.gone = designMessage(e);
        else this.paperError = this.message(e);
      }
    },
    async resolveRemote() {
      if (this.isolating) return;
      this.stop();
      clearTimeout(this.expiryTimer);
      const id = this.generation;
      this.snapshot?.dispose();
      this.snapshot = null;
      this.updateShare(null);
      this.prefetchingShare = false;
      this.showAuthButton = false;
      this.claimAuthStatus = '';
      this.customerName = '';
      this.dialog = false;
      this.styles = [];
      this.suiteReady = false;
      this.proof = null;
      this.flat = true;
      this.remoteError = this.error = this.paperError = this.gone = '';
      try {
        const { grant, customerName = '', manifest, viewer, viewerFor, styles, history = [] } = await this.source();
        if (this.generation !== id) return;
        this.customerName = customerName;
        this.setReceipt(manifest);
        this.spec = specTags([manifest]).join('');
        this.hasPouch = isPouch(manifest);
        this.hasCustomBox = manifest.templateId === 'custom:gift-box';
        if (styles?.length) {
          this.suiteFiles = new Map();
          this.reviewed = new Set();
          this.snapshot = { dispose: () => this.suiteFiles.forEach(s => s.dispose()) };
          for (const item of styles.flatMap(s => s.items)) {
            this.suiteFiles.set(item.versionId, designSnapshot(viewerFor(item), item));
          }
          this.styles = styles.map(suiteStyle);
          this.proof = (this.suiteFiles.get(manifest.versionId) || [...this.suiteFiles.values()][0]).proof;
          this.hasPouch = this.styles.some(s => s.hasPouch);
          this.hasCustomBox = this.styles.some(s => s.hasCustomBox);
          this.versionId = manifest.versionId;
          this.history = history;
          this.updateShare(grant || this.grants?.find(this.versionId));
          if (this.mode === 'admin' && !this.canForward) this.prefetchAdminShare(id);
          if (this.mode === 'customer') this.prepareCustomerForwardShare(id);
          if (this.mode === 'share') this.checkFirstExternalClaim(id);
          this.loadStyle(0);
          this.watchExpiry();
          return;
        }
        this.snapshot = designSnapshot(viewer, manifest);
        const proof = this.snapshot.proof;
        if (proof.boards.length) proof.boards[0].src = await this.snapshot.flat(0);
        if (this.generation !== id) return;
        this.versionId = manifest.versionId;
        this.history = history;
        this.proof = proof;
        this.updateShare(grant || this.grants?.find(this.versionId));
        if (this.mode === 'admin' && !this.canForward) this.prefetchAdminShare(id);
        if (this.mode === 'customer') this.prepareCustomerForwardShare(id);
        if (this.mode === 'share') this.checkFirstExternalClaim(id);
        if (proof.missingFlat) {
          this.resetPaper();
          if (proof.render) this.switchView(false);
        } else this.choose(0);
        this.measure();
        this.watchExpiry();
      } catch (e) {
        if (this.generation !== id) return;
        this.snapshot?.dispose();
        this.snapshot = null;
        if (this.mode === 'share' && isShareGone(e)) this.gone = designMessage(e);
        else this.remoteError = e?.msg && this.mode === 'staff' ? e.msg : this.message(e);
      }
    },
    // A share that expires while open turns into the expired notice instead of lingering.
    watchExpiry() {
      clearTimeout(this.expiryTimer);
      if (this.mode !== 'share' || !this.proof || !this.expiresAt || !this.visible || this.clockAhead) return;
      const delay = this.expiresAt * 1000 - Date.now();
      if (delay <= 0) return;
      this.expiryTimer = setTimeout(() => this.resolveRemote(), Math.min(86400000, delay + 1000));
    },
    pickVersion(e) {
      const version = this.history[Number(e.detail.value)];
      if (!version || version.versionId === this.versionId) return;
      this.params = { ...this.params, versionId: version.versionId };
      this.resolveRemote();
    },
    // Staff sessions end and shares are revoked independently of this page.
    lost(e) {
      if (this.mode === 'staff' && !staffSession()) return true;
      return this.mode === 'share' && isShareGone(e);
    },
    measureNav() {
      const info = uni.getWindowInfo ? uni.getWindowInfo() : uni.getSystemInfoSync();
      const status = info?.statusBarHeight || 0;
      let menu;
      if (typeof uni.getMenuButtonBoundingClientRect === 'function') {
        try { menu = uni.getMenuButtonBoundingClientRect(); } catch { /* Use the status bar inset. */ }
      }
      this.navTop = menu?.height ? Math.max(status, menu.top + menu.height / 2 - 22) : status;
      this.navHeight = this.navTop + 44;
    },
    showPhoto() { uni.previewImage({ urls: [this.proof.product.image] }); },
    setReceipt(data) {
      this.confirmedTime = formatTime(data.confirmedAt);
      this.termsLabel = data.termsVersion ? ' · 条款 ' + data.termsVersion.toUpperCase() + ' 已留痕' : '';
    },
    confirmVersion() {
      if (this.confirming || this.confirmed || this.mode !== 'share' || this.paperError) return;
      if (this.styles.length ? !this.suiteReady : !this.board?.src) return;
      this.dialog = true;
    },
    async submitConfirmation(version) {
      if (!this.dialog || version !== TERMS_VERSION || this.confirming || this.confirmed || this.mode !== 'share') return;
      const id = this.versionId;
      this.confirming = true;
      try {
        const receipt = await this.client.confirm(id, version);
        if (this.versionId === id) this.setReceipt(receipt);
        this.dialog = false;
      } catch (e) {
        if (isShareGone(e)) this.gone = designMessage(e);
        else uni.showToast({ title: this.message(e), icon: 'none' });
      } finally { this.confirming = false; }
    },
    switchView(flat) {
      if (!flat && this.proof?.studio && !this.proof.render) return;
      if (!this.proof || this.flat === flat) return;
      this.cancel();
      this.flat = flat;
      if (this.proof.studio) {
        this.paperError = '';
        this.resetPaper();
        if (!flat) this.fill(this.proof.render, () => this.snapshot.render());
        return;
      }
      // A lease covers both the in-flight download and the mounted scene.
      if (!flat && !this.releaseScene && !this.error) this.load();
      else this.measure();
    },
    leave() {
      if (this.managed && followsDesignManager(getCurrentPages())) {
        uni.navigateBack({ delta: 1 });
        return;
      }
      const stay = () => uni.showToast({ title: '请从右上角关闭预览', icon: 'none' });
      if (typeof wx !== 'undefined' && typeof wx.exitMiniProgram === 'function') wx.exitMiniProgram({ fail: stay });
      else stay();
    },
    measure() {
      const generation = this.generation;
      this.$nextTick(() => {
        uni.createSelectorQuery().in(this).select('.proof-stage').boundingClientRect().exec(([rect]) => {
          if (!rect || generation !== this.generation) return;
          this.center = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
          if (this.proof?.studio) return;
          const info = uni.getWindowInfo ? uni.getWindowInfo() : uni.getSystemInfoSync();
          const render = buildModelRenderConfig({ width: rect.width, height: rect.height, pixelRatio: info.pixelRatio, compatibility: this.compatibility });
          if (render) this.size = { ...render, displayWidth: rect.width, displayHeight: rect.height };
        });
      });
    },
    stop() {
      this.generation++;
      clearTimeout(this.timer);
      this.releaseScene?.();
      this.releaseScene = null;
      this.scenePath = '';
      this.ready = false;
      this.command = {};
      this.open = false;
      this.preset = '';
    },
    async load(fallback) {
      if (!this.snapshot || this.proof?.studio) return;
      this.stop();
      const generation = this.generation;
      this.error = '';
      this.progress = '正在准备礼盒';
      this.compatibility = !!fallback?.compatibility;
      this.postprocessing = !fallback;
      this.measure();
      this.releaseScene = acquireModelScene('design-preview', () => this.fail('预览已暂停'));
      this.timer = setTimeout(() => this.fail('加载超时，请重试'), 60000);
      try {
        const asset = await this.snapshot.scene();
        if (generation !== this.generation) return;
        this.proof.model.config = asset.config;
        this.progress = '正在渲染设计稿';
        this.scenePath = asset.path;
      } catch (e) {
        if (generation !== this.generation) return;
        if (this.lost(e)) return this.resolveRemote();
        this.fail(this.message(e));
      }
    },
    valid(event) {
      return this.scenePath && Number(event.currentTarget.dataset.generation) === this.generation;
    },
    loaded(event) {
      if (!this.valid(event)) return;
      clearTimeout(this.timer);
      this.ready = true;
    },
    failed(event) {
      if (!this.valid(event)) return;
      const fallback = buildModelRenderRetry(event.detail, !this.postprocessing);
      if (fallback) return this.load(fallback);
      this.fail(event.detail?.stage === 'proof' ? '设计分版加载失败' : '3D 预览暂不可用');
    },
    fail(message) { this.stop(); this.error = message; },
    retry() { this.error = ''; this.load(); },
    state(event) {
      if (!this.valid(event)) return;
      this.open = event.detail.openness >= .5;
      this.preset = event.detail.preset || '';
    },
    send(type, value = '') { this.command = { id: (this.command.id || 0) + 1, type, value }; },
    choose(i) {
      this.index = i;
      this.paperError = '';
      this.resetPaper();
      if (this.board) this.fill(this.board, () => this.snapshot.flat(i));
    },
    reloadPaper() {
      this.paperError = '';
      if (this.proof?.studio && !this.flat) this.fill(this.proof.render, () => this.snapshot.render());
      else this.choose(this.index);
    },
    async fill(target, read) {
      if (!this.snapshot || target.src) return;
      const proof = this.proof;
      try {
        const src = await read();
        if (this.proof === proof) target.src = src;
      } catch (e) {
        if (this.proof !== proof) return;
        if (this.lost(e)) return this.resolveRemote();
        if (this.board === target) this.paperError = this.message(e);
      }
    },
    resetPaper() { this.scale = 1; this.x = 0; this.y = 0; this.cancel(); },
    zoom(step, prev = this.center, now = prev) {
      if (!this.center || !this.board) return;
      const scale = Math.max(1, Math.min(4, this.scale + step));
      const ratio = scale / this.scale;
      // Keep the point under the pinch midpoint, clamping to the fitted artwork, not its letterbox.
      const [w, h] = this.board.size;
      const { displayWidth: width, displayHeight: height } = this.size;
      const fit = .94 * Math.min(width / w, height / h) * scale;
      this.x = clamp(now.x - this.center.x - (prev.x - this.center.x - this.x) * ratio, Math.max(0, (w * fit - width) / 2));
      this.y = clamp(now.y - this.center.y - (prev.y - this.center.y - this.y) * ratio, Math.max(0, (h * fit - height) / 2));
      this.scale = scale;
    },
    start(e) {
      this.last = gesture(e.touches);
      this.origin = this.last.count === 1 ? this.last : null;
      this.tapStart = this.origin ? Date.now() : 0;
      if (!this.origin) this.lastTap = null;
    },
    move(e) {
      if (!e.touches.length || !this.last) return;
      const now = gesture(e.touches), prev = this.last;
      if (now.count !== prev.count) return this.start(e);
      if (this.origin && Math.hypot(now.x - this.origin.x, now.y - this.origin.y) > 10) this.tapStart = 0;
      this.zoom(prev.distance ? this.scale * (now.distance / prev.distance - 1) : 0, prev, now);
      this.last = now;
    },
    end(e) {
      // A remaining finger can pan, but must not turn the pinch into a swipe or tap.
      if (e?.touches?.length) {
        this.cancel();
        this.last = gesture(e.touches);
        return;
      }
      const start = this.origin, last = this.last, tap = this.lastTap;
      const time = Date.now(), elapsed = time - this.tapStart;
      this.cancel();
      if (start && last) {
        const dx = last.x - start.x, dy = last.y - start.y;
        if (elapsed < 260 && Math.hypot(dx, dy) <= 10) {
          if (tap && time - tap.time < 330 && Math.hypot(last.x - tap.x, last.y - tap.y) < 30) this.resetPaper();
          else this.lastTap = { x: last.x, y: last.y, time };
        } else if (this.flat && this.scale === 1 && Math.abs(dx) > Math.max(40, Math.abs(dy))) {
          const next = this.index - Math.sign(dx);
          if (this.proof.boards[next]) this.choose(next);
        }
      }
    },
    cancel() { this.origin = this.last = this.lastTap = null; this.tapStart = 0; },
  },
};
</script>

<style lang="scss" scoped>
.receipt{flex:none;text-align:center;background:$sj-success-soft;color:$sj-success-foreground;padding:9px 5px;font-size:12px;line-height:18px;font-weight:600}
.banner-btn{flex:none;flex-shrink:0;width:auto;margin:0;padding:0 12px;height:28px;line-height:28px;border-radius:999px;background:$sj-surface;color:$sj-foreground;font-size:12px;font-weight:600;white-space:nowrap}
.banner-btn::after{border:none}
.banner-btn[disabled]{opacity:.65}
.banner-badge{flex:none;flex-shrink:0;padding:0 10px;height:26px;line-height:26px;border-radius:999px;background:$sj-primary-hover;color:$sj-primary-foreground;font-size:12px;font-weight:500;white-space:nowrap}
.legacy-banner{flex:none;display:flex;align-items:center;justify-content:space-between;gap:10px;margin:9px 10px 0;padding:10px 14px;min-height:46px;box-sizing:border-box;border-radius:11px;background:$sj-primary;color:$sj-surface;font-weight:600;font-size:15px}
.legacy-banner-title{min-width:0;line-height:22px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1}
.legacy-banner-actions{display:flex;align-items:center;gap:6px;flex:none;flex-shrink:0}
.legacy-tips{height:20vh;flex:none}
.proof{height:100vh;box-sizing:border-box;display:flex;flex-direction:column;background:$sj-surface;color:$sj-foreground;overflow:hidden;padding-bottom:env(safe-area-inset-bottom)}
.proof-nav{position:relative;flex:none;box-sizing:border-box;text-align:center;font-size:16px;font-weight:600;line-height:44px;background:$sj-surface;color:$sj-foreground}
.proof-nav-title{display:inline-block;max-width:60%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;vertical-align:top}
.proof-back{position:absolute;bottom:0;left:6px;display:flex;align-items:center;justify-content:center;width:44px;height:44px;padding:0;margin:0;background:transparent}
.proof-back::after{border:0}
.back-icon{width:24px;height:24px}
.heading,.commands,.choices,.views,.switch,.action,.preset{display:flex;align-items:center}
.heading{padding:15px 16px;justify-content:space-between;gap:8px;flex-wrap:wrap}
.loading-art{width:75%;height:45%;max-width:440px}
.heading>view:first-child{min-width:0;max-width:100%}
.heading .title{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.title{font-size:19px;font-weight:600;line-height:28px}
.muted,.caption{font-size:12px;color:#71717a;line-height:20px}
.switch{background:#f1f1f2;padding:3px;border-radius:7px}
.mode,.action,.choice,.preset{background:transparent;margin:0;padding:0;color:inherit;font-size:14px;line-height:44px;border-radius:5px}
.mode::after,.action::after,.choice::after,.preset::after{border:0}
.mode{padding:0 12px;line-height:38px;color:#60606a;font-size:13px}
.chosen{background:#fff;color:#161619;box-shadow:0 1px 3px rgba(0,0,0,.09);font-weight:600}
.proof-stage{position:relative;flex:1;min-height:0;overflow:hidden;background:#edf0f2}
.surface,.paper,.notice{position:absolute;inset:0;width:100%;height:100%;display:block}
.gone .title{font-size:17px}
.version-pick{display:inline-block}
.notice{display:flex;flex-direction:column;justify-content:center;gap:14px;align-items:center;background:#edf0f2}
.paper{display:flex;align-items:center;justify-content:center;touch-action:none}
.print{width:94%;height:94%;display:block;pointer-events:none}
.toolbar{width:100%;max-width:580px;margin:0 auto;box-sizing:border-box;padding:12px 16px 8px}
.commands{gap:12px}
.action{height:46px;padding:0 18px;gap:7px;justify-content:center;border-radius:7px;box-shadow:inset 0 0 0 1px #dedee2;background:white;white-space:nowrap}
.commands .action{flex:1;padding:0}
.icon{width:19px;height:19px}
.main{background:#19191c;color:white;box-shadow:none}
.main .icon{filter:brightness(0) invert(1)}
.caption{text-align:center;padding:8px 0 3px}
.choices{gap:4px;overflow-x:auto}
.product-info{display:flex;align-items:center;gap:12px;padding:6px 16px;font-size:14px}
.product-info image{width:56px;height:56px;border-radius:8px;flex:none}
.action.finalize{margin:6px 16px 10px;flex:none}
.finalize[disabled]{background:#e9edef;color:#516067}
.choice{flex:1 0 auto;padding:0 12px;font-size:13px;white-space:nowrap}
.selected{background:#18181b;color:#fff}
.views{gap:3px;margin-bottom:10px}
.preset{flex:1;min-width:44px;height:54px;justify-content:center;flex-direction:column;gap:4px;font-size:12px;line-height:17px;color:#46464e;white-space:nowrap}
.cube{width:21px;height:21px;opacity:.78}
.current{background:#edf0f2;color:#18181b;font-weight:600}
.current .cube{opacity:1}
@media (max-width:355px){
  .heading,.toolbar{padding:10px;gap:4px}
  .mode{padding:0 8px}
  .heading .muted{font-size:11px}
}
@media (max-height:480px){
  .heading,.toolbar{padding:4px 12px}
  .caption,.heading .muted{display:none}
  .preset{height:44px;gap:1px}
  .views{margin-bottom:4px}
}
@media (max-height:480px) and (min-width:600px){
  .toolbar{display:flex;justify-content:center;gap:12px;max-width:none;align-items:center}
  .choices,.views{flex:1;margin-bottom:0}
  .commands{width:46%;max-width:360px}
}
</style>
