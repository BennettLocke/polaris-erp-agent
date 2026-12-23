<template>
  <view class="desk">
    <view v-if="!allowed" class="empty">仅供测试环境的管理员查看</view>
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
          <input v-model="query" class="keyword" placeholder="搜索设计单号、客户或礼盒" confirm-type="search" @confirm="search" />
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
      <view class="summary"><text>{{ staff ? total : results.length }} 张设计单</text><text>{{ staff ? '员工测试站 · 只读' : '演示数据 · 更改仅本机有效' }}</text></view>
      <view v-if="error" class="empty">{{ error }}<button class="manage" @tap="search">重新加载</button></view>
      <view v-else-if="!busy && !results.length" class="empty">没有匹配的设计单</view>
      <view v-for="order in results" :key="order.key" class="order">
        <view class="row" @tap="open(order)">
          <image v-if="order.cover" class="cover" :src="order.cover" mode="aspectFit" />
          <view v-else class="cover pending">{{ order.failed ? '暂无预览' : '' }}</view>
          <view class="info">
            <view class="line"><text class="name">{{ order.title }}</text><text class="version">V{{ order.version }}</text></view>
            <view class="detail"><text v-if="!staff" class="swatch" :style="{ background: order.color }"></text>{{ order.client }} · {{ order.label }}<text v-if="staff && order.color"> · {{ order.color }}</text></view>
            <view class="line"><text class="number">{{ order.number }}</text>
              <text class="status" :class="order.status">{{ staff ? order.designer : labels[order.status] }}</text></view>
            <view v-if="staff && order.status === 'disabled'" class="detail revoke">已停用</view>
          </view>
        </view>
        <view class="actions">
          <button class="manage" @tap="manage(order)">{{ staff ? '历史版本' : '版本与分享' }}</button>
          <button class="preview" @tap="open(order)">查看预览</button>
          <button v-if="!staff && order.status === 'live'" class="primary" :data-key="order.key" open-type="share">分享</button>
          <button v-else-if="!staff" class="primary" @tap="manage(order)">创建分享</button>
        </view>
      </view>
      <view v-if="busy" class="summary">加载中…</view>
      <button v-else-if="staff && results.length < total && !error" class="manage more" @tap="more">加载更多</button>
      <view v-if="selected && staff" class="scrim" @tap="current = ''">
        <view class="sheet" @tap.stop>
          <view class="line"><text class="name">历史版本</text><button class="clear" aria-label="关闭" @tap="current = ''">×</button></view>
          <view v-if="historyMessage" class="detail">{{ historyMessage }}</view>
          <scroll-view scroll-y class="history">
            <view v-for="v in history" :key="v.versionId" class="option" @tap="open(selected, v.versionId)">
              <view class="info">V{{ v.versionNo }} · {{ v.title }}<view class="detail">{{ v.designer }} · {{ v.publishedAt }}</view></view>
              <text class="status">{{ v.versionId === latest ? '当前版' : '查看' }}</text>
            </view>
          </scroll-view>
        </view>
      </view>
      <view v-else-if="selected" class="scrim" @tap="current = ''" @touchmove.stop.prevent>
        <view class="sheet" @tap.stop>
          <view class="line"><text class="name">{{ selected.title }} · V{{ selected.version }}</text>
            <button class="clear" aria-label="关闭" @tap="current = ''">×</button></view>
          <view class="option">
            <view><view>当前版本 V{{ selected.version }}</view><view class="detail">本机已有分享随版本更新</view></view>
            <button class="preview" @tap="change('publish')">{{ selected.version === 1 ? '发布 V2' : '恢复 V1' }}</button>
          </view>
          <view class="option">
            <view><view>{{ labels[selected.status] }}</view>
              <view v-if="selected.status === 'live'" class="detail">{{ expiry }} 到期</view>
            </view>
            <button v-if="selected.status === 'live'" class="revoke" @tap="revoke">撤销分享</button>
            <view v-else class="duration">
              <button v-for="n in [1,7,30]" :key="n" class="period" :class="{ picked: days === n }" @tap="days = n">{{ n }} 天</button>
            </view>
          </view>
          <view v-if="selected.status === 'live'" class="actions">
            <button class="preview" @tap="open(selected)">客户视角</button>
            <button class="primary wide" :data-key="selected.key" open-type="share">分享给好友</button>
          </view>
          <view v-else class="actions">
            <button v-if="selected.token" class="preview" @tap="visit(selected.token)">查看失效页</button>
            <button class="primary wide" @tap="change('issue')">生成演示分享</button>
          </view>
        </view>
      </view>
    </template>
  </view>
</template>

<script>
import { getAuthState } from '../../stores/auth.js';
import { buildShareOptions } from '../../utils/share.js';
import { openManagedPreview } from '../../utils/design-preview-entry.js';
import { staffBuild, connectStaff, staffSession, staffMessage, staffPublishedTime, validId } from '../../api/design-staff.js';
import { temporaryFiles, checkPng } from '../../utils/design-snapshot.js';
import { canManageDesignDemo, createDesignDemo, demoBuild, designStatuses, filterDesigns, previewPath } from '../../api/design-demo.js';

export default {
  data() {
    return { allowed: false, sampleMode: false, orders: [], current: '', query: '', status: 'all', days: 7,
      staff:staffBuild(), connected:false, busy:false, error:'', page:0, total:0, designerIndex:0,
      designers:['全部设计师'], history:[], historyMessage:'', latest:'',
      labels: designStatuses, tabs: Object.entries(designStatuses).map(([id, name]) => ({ id, name })) };
  },
  computed: {
    results() { return this.staff ? this.orders : filterDesigns(this.orders, this.query, this.status); },
    selected() { return this.orders.find(o => o.key === this.current); },
    expiry() {
      const date = new Date(this.selected?.until || 0);
      return (date.getMonth() + 1) + ' 月 ' + date.getDate() + ' 日';
    },
  },
  watch: {
    query() { this.deferSearch(350); },
    status() { this.deferSearch(0); },
  },
  onLoad(params) {
    this.sampleMode = !this.staff && params.demo === '1' && demoBuild() && wx.getAccountInfoSync().miniProgram.envVersion === 'develop';
    if (this.staff) this.tabs = [{id:'all',name:'全部'},{id:'published',name:'已发布'},{id:'disabled',name:'已停用'}];
    uni.hideShareMenu();
  },
  onShow() {
    if (this.staff) {
      this.allowed = true;
      if (this.connected && !staffSession()) this.disconnect();
      return;
    }
    const { token, user } = getAuthState();
    this.allowed = this.sampleMode || canManageDesignDemo(token, user?.role || user?.role_key || user?.roleCode || user?.role_code);
    this.refresh();
  },
  onUnload() { if (this.staff) this.disconnect(); },
  onReachBottom() { if (this.staff && !this.error) this.more(); },
  onShareAppMessage(event) {
    const item = this.orders.find(o => o.key === event?.target?.dataset?.key);
    if (this.staff || !this.allowed || !item?.shareToken || item.status !== 'live' || item.until <= Date.now()) {
      return { title: '设计分享已失效', path: previewPath('invalid'), imageUrl: '/static/images/product-placeholder.png' };
    }
    return buildShareOptions({ title: item.title + ' · 礼盒设计预览（演示）', imageUrl: item.cover, path: previewPath(item.shareToken) });
  },
  methods: {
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
      clearTimeout(this.debounce);
      this.requestId = null;
      staffSession()?.close();
      this.files?.dispose();
      Object.assign(this, { orders:[], current:'', history:[], designers:['全部设计师'], designerIndex:0,
        total:0, query:'', status:'all', error:'', busy:false });
    },
    staffFailure(err) {
      if (!staffSession()) this.disconnect();
      this.error = staffMessage(err);
    },
    deferSearch(delay) {
      if (!this.connected) return;
      clearTimeout(this.debounce);
      this.debounce = setTimeout(() => this.search(), delay);
    },
    pickDesigner(e) {
      this.designerIndex = Number(e.detail.value);
      this.search();
    },
    search() {
      if (!this.connected) return;
      clearTimeout(this.debounce);
      this.fetchPage(1);
    },
    more() {
      if (this.connected && !this.busy && this.orders.length < this.total) this.fetchPage(this.page + 1);
    },
    async fetchPage(page) {
      const client = staffSession(), id = this.requestId = {};
      this.busy = true;
      this.error = '';
      try {
        if (page === 1) {
          this.orders = [];
          this.total = 0;
          this.files?.dispose();
          this.files = temporaryFiles();
        }
        const designer = this.designerIndex ? this.designers[this.designerIndex] : '';
        const data = await client.list({ keyword:this.query.trim(), status:this.status, page, designer });
        if (this.requestId !== id) return;
        if (!Array.isArray(data.items) || !data.items.every(o => validId(o.orderId) && validId(o.versionId))) throw Error();
        const names = (data.designers || []).map(d => typeof d === 'string' ? d : d?.name).filter(Boolean);
        this.designers = ['全部设计师', ...new Set([designer, ...names].filter(Boolean))];
        this.designerIndex = designer ? this.designers.indexOf(designer) : 0;
        this.page = page;
        this.total = data.total;
        this.orders.push(...data.items.map(o => ({ key:o.orderId, number:o.orderNo, title:o.title, version:o.versionNo,
          label:o.boxLabel, client:o.customer?.name || o.customer, designer:o.designer?.name || o.designer,
          color:o.color, status:o.status, cover:'', failed:false })));
        const queue = data.items.slice();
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
      } catch (e) { if (this.requestId === id) this.staffFailure(e); }
      finally { if (this.requestId === id) this.busy = false; }
    },
    refresh() {
      try { this.orders = this.allowed ? createDesignDemo(uni).list() : []; }
      catch { uni.showToast({ title: '无法读取本机演示单', icon: 'none' }); }
    },
    async manage(order) {
      this.current = order.key;
      if (!this.staff) { this.days = 7; this.refresh(); return; }
      this.history = [];
      this.historyMessage = '加载中…';
      const client = staffSession();
      try {
        const { history, manifest } = await client.detail({ orderId:order.key });
        if (this.current !== order.key || !client.active) return;
        this.latest = manifest.versionId;
        this.history = history.filter(v => validId(v.versionId)).map(({ versionId, versionNo, designer, publishedAt, title }) =>
          ({ versionId, versionNo, designer, publishedAt:staffPublishedTime(publishedAt), title }));
        this.historyMessage = this.history.length ? '' : '暂无版本';
      } catch (e) {
        if (!staffSession()) this.staffFailure(e);
        else if (this.current === order.key) this.historyMessage = staffMessage(e);
      }
    },
    visit(token) { if (this.allowed) openManagedPreview(uni, { s: token }); },
    open(order, versionId) {
      if (!this.allowed) return;
      if (this.staff) {
        if (staffSession()) openManagedPreview(uni, { staff:'1', orderId:order.key, versionId });
        return;
      }
      if (order.status === 'live') return this.visit(order.token);
      openManagedPreview(uni, { sample: order.key, v: order.version });
    },
    change(action) {
      if (this.staff) return;
      try { createDesignDemo(uni).update(this.current, action, this.days); this.refresh(); }
      catch { uni.showToast({ title: '更改未保存', icon: 'none' }); }
    },
    revoke() {
      const key = this.current;
      uni.showModal({ title: '撤销演示分享？', content: '仅在本机模拟失效，已发到其他设备的演示卡片不受影响。',
        success: ({ confirm }) => { if (confirm && key === this.current) this.change('revoke'); } });
    },
  },
};
</script>

<style scoped>
.desk{background:#f6f6f5;min-height:100vh;color:#19191c;padding-bottom:env(safe-area-inset-bottom)}
.filters{background:#fff;position:sticky;top:0;padding:12px 16px 0;z-index:1}
.search,.tabs,.summary,.row,.line,.actions,.option{display:flex;align-items:center}
.search{background:#f5f5f6;border-radius:7px;height:42px;padding:0 0 0 15px;gap:12px}
.lens{width:12px;height:12px;border:1.5px solid #77777f;border-radius:50%;position:relative}
.lens::after{content:"";position:absolute;width:6px;height:1.5px;background:#77777f;bottom:-2px;right:-4px;transform:rotate(45deg)}
.keyword{flex:1;font-size:14px}
.tab,.clear,.manage,.preview,.primary,.revoke{margin:0;background:transparent;border:0;padding:0;line-height:44px;font-size:14px;color:inherit}
.tab::after,.clear::after,.manage::after,.preview::after,.primary::after,.revoke::after{border:0}
.clear{width:44px;color:#62626a;font-size:24px}
.tab{flex:1;color:#65656a;line-height:50px;border-radius:0}
.active{font-weight:600;color:#18181b;box-shadow:inset 0 -2px #18181b}
.summary,.option,.line{justify-content:space-between}
.summary{font-size:12px;color:#717178;padding:18px 16px 10px}
.order{background:white;margin:0 12px 12px;padding:14px 14px 9px;border-radius:8px;border:1px solid #ededee}
.row{gap:14px}
.cover{width:30%;max-width:132px;height:85px}
.info{flex:1;min-width:0}
.name{font-weight:600;font-size:17px}
.version,.number,.status,.detail{font-size:12px;color:#73737b}
.detail{margin:7px 0;line-height:18px}
.swatch{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:5px}
.duration{display:flex;gap:3px}
.period{font-size:13px;width:53px;line-height:40px;background:#f4f4f5;padding:0}
.picked{background:#18181b;color:white}
.version{color:#52525b}
.live{color:#087766}
.expired,.revoke{color:#aa4536}
.actions{gap:8px;margin-top:12px;border-top:1px solid #f0f0f1;padding-top:8px}
.manage{margin-right:auto;color:#56565f;font-size:13px}
.preview,.primary{padding:0 12px;line-height:40px;border-radius:6px;box-shadow:inset 0 0 0 1px #e5e5e7;font-size:13px}
.primary{background:#19191c;color:white;box-shadow:none;min-width:68px}
.wide{flex:1}
.empty{text-align:center;color:#71717a;padding:88px 20px;font-size:14px}
.scrim{position:fixed;inset:0;z-index:3;display:flex;align-items:flex-end;background:rgba(0,0,0,.45)}
.sheet{background:white;padding:14px 20px calc(20px + env(safe-area-inset-bottom));width:100%;font-size:15px;box-sizing:border-box;border-radius:12px 12px 0 0;max-height:100vh;overflow:auto}
.option{padding:14px 0 6px;border-top:1px solid #eee}
.login{padding:40px 20px;max-width:430px;margin:auto}
.access{height:44px;background:white;padding:0 12px;border-radius:6px;margin:18px 0}
.history{max-height:60vh}
.exit{margin:0}
.more{margin:auto}
.pending{background:#f4f4f5;text-align:center;font-size:12px;line-height:85px;color:#71717a}
.name,.info{overflow-wrap:anywhere}
.version,.status{flex:none;margin-left:6px}
</style>
