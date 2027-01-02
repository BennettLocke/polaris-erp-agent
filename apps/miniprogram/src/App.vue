<script>
import { refreshCurrentUser, syncAuthState } from './stores/auth';

export default {
  onLaunch(options) {
    if (options?.path === "pages/sales-share/index") return;
    syncAuthState();
  },
  onShow(options) {
    if (options?.path === "pages/sales-share/index") return;
    const state = syncAuthState();
    if (state.token && !state.loading) refreshCurrentUser().catch(() => {});
  },
};
</script>

<style lang="scss" src="./styles/base.scss"></style>
