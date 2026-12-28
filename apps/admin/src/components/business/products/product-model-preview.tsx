import {registerDesignManifest} from "./proof-geometry/guide-axes.js";
import {scanFile,scanModel,sceneTools,type SceneTools} from "./workbench-scene";
import {bagPreview} from "./carry-bag/preview";
import { useEffect, useId, useRef, useState, type ReactNode, type ComponentProps } from "react";
import { AlertCircle, Loader2, Package, PackageOpen, RefreshCw, RotateCcw } from "lucide-react";

import type { Probe } from "./product-model-calibration";
import { useGlobalRender, type Profile } from "./global-render-controls";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import type { BoxAnimationState } from "./product-model-preview.helpers";
import type { ProductModelConfig } from "@/types";
import "./product-model-preview.css";
import { PhotoCompare, type Comparison } from "./product-model-compare";
import { productModelMaterialIndices } from "./product-model-material-selection";

export interface ProductModelPreviewProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  model: { id?: number; url: string; file_name: string; animation_count: number } | null;
  config?: ProductModelConfig | null;
  activeColor?: string;
  children: ReactNode;
  comparison?: Comparison;
}

export function ProductModelPreview({ open, onOpenChange, model, config, activeColor, comparison, children }: ProductModelPreviewProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? <DialogContent className="product-model-preview-dialog" aria-describedby={undefined}>
        <DialogHeader className="product-model-preview-header">
          <DialogTitle>设置颜色</DialogTitle>
          {model ? <span className="product-model-preview-filename" title={model.file_name}>{model.file_name}</span> : null}
        </DialogHeader>
        <div className="product-model-preview-layout">
          {model ? <ModelViewport key={`${model.url}\0${model.file_name}\0${model.animation_count}`} model={model} comparison={comparison} config={config} activeColor={activeColor} /> :
            <div className="product-model-preview-empty" role="status">暂无模型</div>}
          <aside className="product-model-settings" aria-label="模型配色">{children}</aside>
        </div>
      </DialogContent> : null}
    </Dialog>
  );
}

export default ProductModelPreview;

type ViewerCommands = { reset: () => void; toggle: () => void; seek: (openness: number) => void; color: (indices: number[], hex?: string) => void; profile: (value: Profile) => void };

export function ModelViewport({ model, config, activeColor, comparison, tools, compare, overlay, extra, file, globalEdit, digest }: Omit<ProductModelPreviewProps, "open" | "onOpenChange" | "model" | "children"> & { model: NonNullable<ProductModelPreviewProps["model"]>;tools?:SceneTools;compare?:boolean;overlay?:ReactNode;extra?:ReactNode;file?:File;globalEdit?:boolean;digest?:string }) {
  const toolsRef=useRef(tools);
  toolsRef.current=tools;
  const hostRef = useRef<HTMLDivElement>(null);
  const commands = useRef<ViewerCommands | null>(null);
  const probe=useRef<Probe|null>(null);
  const [viewRevision,changedView]=useState(0);
  const [attempt, setAttempt] = useState(0);
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const [animationState, setAnimationState] = useState<BoxAnimationState | null>(null);
  const opennessId = useId();
  const configRef = useRef(config);
  configRef.current = config;
  const colorRef = useRef(activeColor);
  colorRef.current = activeColor;
  const overrides = config?.material_colors?.[comparison?.selectedKey ?? ""];
  const overridesRef = useRef(overrides);
  overridesRef.current = overrides;
  const { profile, bar, published, previewing } = useGlobalRender();
  const onLighting=comparison?.onLighting;
  useEffect(()=>{if(published)onLighting?.(published);},[published,onLighting]);
  const pending = useRef(profile);
  pending.current = profile;
  const materialKey = productModelMaterialIndices(config).join(",");
  useEffect(() => { commands.current?.color(productModelMaterialIndices(configRef.current), activeColor); }, [materialKey, activeColor, phase, overrides, config?.lining]);
  useEffect(() => { commands.current?.profile(profile); }, [profile]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let cancelled = false;
    const abort = new AbortController();
    const disposers: (() => void)[] = [];
    let frame = 0;
    setPhase("loading");
    setError("");
    setAnimationState(null);

    function disposeViewer() {
      cancelAnimationFrame(frame);
      commands.current = null;
      probe.current=null;
      while (disposers.length) {
        try { disposers.pop()!(); } catch { /* Continue releasing the remaining GPU resources. */ }
      }
    }

    function fail(reason: unknown) {
      disposeViewer();
      if (cancelled) return;
      setAnimationState(null);
      setError(reason instanceof Error ? reason.message : "模型读取失败，请重试。");
      setPhase("error");
    }

    async function start() {
      // Keep Three and its loaders out of the unopened product editor's bundle path.
      const [THREE, { GLTFLoader }, { OrbitControls }, studio, { setupLights, contactShadow }, { MeshoptDecoder }, helpers, colorHelpers] = await Promise.all([
        import("three"),
        import("three/addons/loaders/GLTFLoader.js"),
        import("three/addons/controls/OrbitControls.js"),
        import("./studio-render"), import("./global-lights"),
        import("three/addons/libs/meshopt_decoder.module.js"),
        import("./product-model-preview.helpers"),
        import("./product-model-color-config.helpers")
      ]);
      if (cancelled) return;
      const development = (import.meta as ImportMeta & { env: { DEV: boolean } }).env.DEV;
      const request = helpers.modelFetchRequest(model.url, window.location.href, development);
      const response = file ? new Response(file) : await fetch(request.url, { signal: abort.signal, credentials: request.credentials, redirect: "error" });
      if (!response.ok) throw new Error(`读取模型失败（${response.status}）。`);
      const buffer = await response.arrayBuffer();
      if (cancelled) return;
      helpers.validateEmbeddedGlb(buffer);
      if (digest && crypto.subtle) {
        const hash=await crypto.subtle.digest("SHA-256",buffer);
        if(Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,"0")).join("")!==digest)throw Error("模型文件已变化，请重新打开商品");
        if(cancelled)return;
      }

      const resources = helpers.createModelResources();
      // Parser dependencies may finish after cancellation or after another dependency fails.
      disposers.push(() => resources.dispose());
      const manager = new THREE.LoadingManager();
      manager.setURLModifier(helpers.embeddedResourceUrl);
      let resourceFailed = false;
      manager.onError = () => { resourceFailed = true; };
      const loader = new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder);
      loader.register((parser) => {
        const getDependency = parser.getDependency.bind(parser);
        parser.getDependency = (type, index) => getDependency(type, index).then((value: unknown) => {
          resources.track(value);
          return value;
        });
        const loadGeometries = parser.loadGeometries.bind(parser);
        parser.loadGeometries = (primitives) => loadGeometries(primitives).then((geometries) => {
          resources.track(geometries);
          return geometries;
        });
        const loadImageSource = parser.loadImageSource.bind(parser);
        parser.loadImageSource = (index, imageLoader) => loadImageSource(index, imageLoader).then((texture) => {
          resources.track(texture);
          return texture;
        });
        return { name: "SJ_product_model_resources" };
      });
      const scan=file && toolsRef.current && !toolsRef.current.layout && file.size<=20*1024*1024
        ? scanFile(file,abort.signal):undefined;
      const gltf = registerDesignManifest(await loader.parseAsync(buffer, ""));
      resources.track(gltf.scenes);
      if (cancelled) { resources.dispose(); return; }
      if (resourceFailed) throw new Error("模型内嵌资源读取失败，请重新导出 GLB 文件。");
      const modelColors = colorHelpers.createModelColorController(gltf.scene, gltf.parser.associations, gltf.parser.json);
      if (digest) comparison?.onOriginalColors?.({asset:digest, colors:modelColors.originalColors()});
      const animation = helpers.createBoxAnimation(gltf.scene, gltf.animations);
      disposers.push(() => animation?.dispose());
      const geometry=await scan;
      if(cancelled)return;
      const result=toolsRef.current?scanModel(gltf.scene,animation,toolsRef.current.layout,geometry):undefined;
      if(result)toolsRef.current?.inspect(result.scan);
      const bounds = helpers.animationEnvelope(gltf.scene, gltf.animations, animation);
      const size = bounds.getSize(new THREE.Vector3());
      const largest = Math.max(size.x, size.y, size.z);
      if (bounds.isEmpty() || ![...bounds.min.toArray(), ...bounds.max.toArray(), largest].every(Number.isFinite) || largest <= 0) {
        throw new Error("模型没有可显示的几何体。");
      }
      // Use the closed footprint, keeping the opening lid out of the contact plane.
      const pose = animation?.getState();
      if (pose) animation?.sample(pose.duration);
      const base = new THREE.Box3().setFromObject(gltf.scene, true);
      if (pose) animation?.sample(pose.time);
      const span = base.getSize(new THREE.Vector3());
      const contact = contactShadow(span.x, span.z);
      contact.position.add(base.getCenter(new THREE.Vector3()).setY(base.min.y));
      resources.track(contact);
      const center = bounds.getCenter(new THREE.Vector3());
      const scale = 4 / largest;
      const radius = bounds.getBoundingSphere(new THREE.Sphere()).radius * scale;
      const pivot = new THREE.Group();
      pivot.position.copy(center).negate();
      pivot.add(gltf.scene, contact);
      const normalized = new THREE.Group();
      normalized.scale.setScalar(scale);
      normalized.add(pivot);
      const scene = new THREE.Scene();
      scene.background = new THREE.Color(0xffffff);
      scene.add(normalized);
      disposers.push(() => scene.clear());

      let renderer: import("three").WebGLRenderer;
      try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false }); }
      catch { throw new Error("浏览器无法启用 3D 渲染，请开启硬件加速后重试。"); }
      // Release model resources before the renderer, even on partial setup failure.
      disposers.unshift(() => {
        renderer.renderLists.dispose();
        renderer.dispose();
        renderer.forceContextLoss();
        renderer.domElement.remove();
      });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 3));
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      const anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy() || 1);
      normalized.traverse(node => {
        if (!(node instanceof THREE.Mesh)) return;
        for (const material of [node.material].flat()) {
          for (const value of Object.values(material)) if (value instanceof THREE.Texture) value.anisotropy = anisotropy;
        }
      });
      const canvas = renderer.domElement;
      canvas.tabIndex = 0;
      canvas.setAttribute("aria-label", "3D 模型");
      canvas.setAttribute("role", "img");
      host!.appendChild(canvas);
      const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 200);
      const controls = new OrbitControls(camera, canvas);
      disposers.push(() => controls.dispose());
      controls.enableDamping = true;
      controls.dampingFactor = 0.09;
      controls.screenSpacePanning = true;
      controls.minPolarAngle = 0.03;
      controls.maxPolarAngle = Math.PI * 0.97;

      const fill = new THREE.HemisphereLight();
      scene.add(fill);
      const fitBounds = bounds.clone();
      fitBounds.min.sub(center).multiplyScalar(scale);
      fitBounds.max.sub(center).multiplyScalar(scale);
      let lights: ReturnType<typeof setupLights> | undefined;
      let environment: import("three").WebGLRenderTarget | undefined;
      let environmentType = "";
      let yaw = 0, pitch = 0;
      const bag = result?.closed ? bagPreview(result.closed,normalized,fitBounds,scene,camera,controls) : undefined;
      disposers.push(() => bag?.release());
      const fit = () => bag?.active ? bag.fit() : studio.frameBounds(fitBounds, camera.aspect, pitch);
      const updateDepth = studio.createDepthUpdater();
      const work = result ? sceneTools(gltf, result, camera, controls, animation, syncAnimation, () => toolsRef.current) : undefined;
      disposers.push(() => work?.dispose());
      function draw() {
        const settings = toolsRef.current?.bag;
        if (!settings && bag?.active) bag.leave(pitch);
        const view = work?.view() ?? camera;
        if (settings) bag?.show(settings);
        if (view === camera) updateDepth(camera, bag?.active ? bag.envelope : fitBounds);
        renderer.render(scene, view);
      }
      function invalidateReading(){if(toolsRef.current?.calibrating)changedView(n=>n+1);}
      controls.addEventListener("change",invalidateReading);
      disposers.push(()=>controls.removeEventListener("change",invalidateReading));
      function orient() {
        lights?.orient(THREE.MathUtils.radToDeg(controls.getAzimuthalAngle()), 90 - THREE.MathUtils.radToDeg(controls.getPolarAngle()));
      }
      controls.addEventListener("change", orient);
      disposers.push(() => {
        controls.removeEventListener("change", orient);
        lights?.dispose();
        fill.dispose();
        scene.environment = null;
        environment?.dispose();
      });
      function applyProfile(value: Profile) {
        bag?.leave(pitch);
        const s = value.settings;
        if (environmentType !== s.environment.type) {
          const pmrem = new THREE.PMREMGenerator(renderer);
          const room = studio.createStudioEnvironment(s.environment.type);
          try {
            const next = pmrem.fromScene(room, s.environment.sigma);
            scene.environment = next.texture;
            environment?.dispose();
            environment = next;
            environmentType = s.environment.type;
          } finally { room.dispose(); pmrem.dispose(); }
        }
        lights?.dispose();
        lights = setupLights(scene, s);
        fill.color.set(s.fillSky);
        fill.groundColor.set(s.fillGround);
        fill.intensity = s.fill.enabled ? s.fill.intensity : 0;
        scene.environmentIntensity = s.reflection.enabled ? s.reflection.intensity : 0;
        renderer.toneMappingExposure = s.exposure;
        yaw = THREE.MathUtils.degToRad(s.view.front + s.view.yaw);
        pitch = THREE.MathUtils.degToRad(s.view.pitch);
        reset();
        orient();
        draw();
      }

      function syncAnimation() {
        const state = animation?.getState() ?? null;
        setAnimationState(state);
        host!.dataset.animationCount = String(state?.clipCount ?? 0);
        if (state) {
          host!.dataset.pose = state.pose;
          host!.dataset.animationTime = state.time.toFixed(4);
        }
      }

      function reset() {
        if (bag?.active) return bag.reset();
        // Clear pending orbit/pan damping before establishing the new reset position.
        controls.enableDamping = false;
        controls.update(0);
        controls.reset();
        const view = fit();
        camera.position.setFromSphericalCoords(view.distance, Math.PI / 2 - pitch, yaw);
        camera.far = view.far;
        camera.updateProjectionMatrix();
        controls.target.set(0, 0, 0);
        controls.minDistance = radius * 0.22;
        controls.maxDistance = view.distance * 8;
        controls.update(0);
        controls.enableDamping = true;
        controls.saveState();
      }

      function resize() {
        const width = host!.clientWidth;
        const height = host!.clientHeight;
        if (width <= 0 || height <= 0) return;
        const aspect = width / height;
        const before = fit().distance;
        invalidateReading();
        camera.aspect = aspect;
        renderer.setSize(width, height, false);
        const next = fit();
        camera.position.sub(controls.target).multiplyScalar(next.distance / before).add(controls.target);
        controls.maxDistance = next.distance * 8;
        camera.far = next.far;
        camera.updateProjectionMatrix();
      }

      const observer = new ResizeObserver(resize);
      observer.observe(host!);
      disposers.push(() => observer.disconnect());
      resize();
      applyProfile(pending.current);
      function applyColor(index: number[], hex?: string) {
        modelColors.apply(index, hex, overridesRef.current, configRef.current?.lining);
        const cover = result?.closed?.cover;
        if (cover) toolsRef.current?.onCoverColor?.("#" + cover.color.getHexString());
        bag?.paint();
      }
      // Probe the unpresented drawing buffer synchronously. The normal frame is
      // restored before yielding, including on errors. This retains the exact
      // camera, lights, textures, tone mapping and pixel ratio of the viewport.
      probe.current=(draft,key,pose,measure)=>{
        const gl=renderer.getContext(), ratio=renderer.getPixelRatio();
        const width=gl.drawingBufferWidth,height=gl.drawingBufferHeight;
        const state=animation?.getState();
        const shell=productModelMaterialIndices(draft);
        work?.clearHighlight();
        try {
          if(state){
            if(state.moving)throw Error("请等待开合动画结束");
            animation?.sample((state.openness>.5)===(pose==="open")?state.time:pose==="open"?0:state.duration);
          }
          return measure((index,value,region)=>{
            if(!modelColors.hasAll([index]))throw Error("当前材质在模型中无对应部件");
            modelColors.apply(shell,draft.sku_colors[key],draft.material_colors?.[key],draft.lining);
            if(value!==undefined)modelColors.probe(index,value);
            const x=region?.x??0,y=region?.y??0,w=region?.size??width,h=region?.size??height;
            renderer.setScissorTest(!!region);
            if(region)renderer.setScissor(x/ratio,y/ratio,w/ratio,h/ratio);
            renderer.render(scene,camera);
            if(gl.isContextLost())throw Error("3D 渲染已中断");
            const data=new Uint8Array(w*h*4);
            gl.readPixels(x,y,w,h,gl.RGBA,gl.UNSIGNED_BYTE,data);
            return {width:w,height:h,data};
          });
        } finally {
          renderer.setScissorTest(false);
          if(state)animation?.sample(state.time);
          modelColors.apply(productModelMaterialIndices(configRef.current),colorRef.current,
            overridesRef.current,configRef.current?.lining);
          renderer.render(scene,camera);
        }
      };
      commands.current = {
        reset,
        toggle: () => { animation?.toggle(); syncAnimation(); },
        seek: (openness) => { if (animation) animation.seek(animation.getState().duration * (1 - openness)); syncAnimation(); },
        color: applyColor,
        profile: value => {
          try { applyProfile(value); } catch (reason) { fail(reason); }
        }
      };
      applyColor(productModelMaterialIndices(configRef.current), colorRef.current);

      function onKeyDown(event: KeyboardEvent) {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key.toLowerCase() === "r" || event.key === "Home") {
          event.preventDefault(); reset();
        } else if ((event.key === " " || event.key === "Enter") && animation && toolsRef.current?.bag?.view !== "bag") {
          event.preventDefault(); commands.current?.toggle();
        } else if (event.key === "+" || event.key === "=" || event.key === "-") {
          event.preventDefault();
          const offset = camera.position.clone().sub(controls.target);
          const distance = THREE.MathUtils.clamp(offset.length() * (event.key === "-" ? 1.15 : 1 / 1.15), controls.minDistance, controls.maxDistance);
          camera.position.copy(controls.target).add(offset.setLength(distance));
          controls.update(0);
        }
      }
      canvas.addEventListener("keydown", onKeyDown);
      controls.listenToKeyEvents(canvas);
      disposers.push(() => canvas.removeEventListener("keydown", onKeyDown));
      function onContextLost(event: Event) {
        event.preventDefault();
        fail(new Error("3D 渲染已中断，请重试。"));
      }
      canvas.addEventListener("webglcontextlost", onContextLost);
      disposers.push(() => canvas.removeEventListener("webglcontextlost", onContextLost));
      syncAnimation();
      let previousTime: number | null = null;
      function render(time: number) {
        if (cancelled) return;
        try {
          const delta = previousTime === null ? 0 : Math.min((time - previousTime) / 1000, 0.1);
          previousTime = time;
          if (animation?.update(delta)) syncAnimation();
          controls.update(delta);
          draw();
          frame = requestAnimationFrame(render);
        } catch (reason) { fail(reason); }
      }
      draw();
      setPhase("ready");
      frame = requestAnimationFrame(render);
    }

    void start().catch((reason: unknown) => { if (!cancelled) fail(reason); });
    return () => { cancelled = true; abort.abort(); disposeViewer(); };
  }, [file??model.url, attempt]);

  const toggleLabel = animationState?.nextAction === "close" ? "合上礼盒" : "打开礼盒";
  const poseLabel = animationState ? ({ open: "已打开", closed: "已合上", opening: "正在打开", closing: "正在合上", paused: "已暂停" }[animationState.pose]) : "";

  return (
    <TooltipProvider>
      <div className="product-model-preview-body" data-compare={compare}>
        {bar(phase === "ready",globalEdit)}
        <PhotoCompare comparison={comparison} config={config} ready={phase === "ready"} profile={profile}
          previewing={previewing} published={published}
          probe={probe} viewRevision={viewRevision} openness={animationState?.openness} moving={animationState?.moving} pose={animationState && animationState.openness>.5?"open":"closed"}
          changePose={animationState ? pose=>commands.current?.seek(pose==="open"?1:0) : undefined}>
        <div className="product-model-preview-stage" data-state={phase} aria-busy={phase === "loading"}>
          <div ref={hostRef} className="product-model-preview-canvas" />
          {phase==="ready"&&overlay}
          {phase === "loading" ? <div className="product-model-preview-status" role="status"><Loader2 className="product-model-preview-spin" aria-hidden="true" /><span>正在加载模型…</span></div> : null}
          {phase === "error" ? <div className="product-model-preview-status" role="alert">
            <AlertCircle aria-hidden="true" /><span>{error}</span>
            <Button variant="outline" size="sm" onClick={() => setAttempt((value) => value + 1)}><RefreshCw data-icon="inline-start" />重试</Button>
          </div> : null}
        </div>
        </PhotoCompare>
        <div className="product-model-preview-toolbar">
          <PreviewIconButton label="重置视角" disabled={phase !== "ready"||!!tools?.focus} onClick={() => commands.current?.reset()}><RotateCcw /></PreviewIconButton>
          {phase === "ready" && animationState && !tools?.focus && tools?.bag?.view !== "bag" ? <>
            <PreviewIconButton label={toggleLabel} aria-pressed={animationState.openness > 0.5} onClick={() => commands.current?.toggle()}>
              {animationState.nextAction === "close" ? <Package /> : <PackageOpen />}
            </PreviewIconButton>
            <label className="sj-sr-only" htmlFor={opennessId}>礼盒打开程度</label>
            <input id={opennessId} className="product-model-preview-range" type="range" min="0" max="100" step="0.1"
              value={animationState.openness * 100} aria-valuetext={`${Math.round(animationState.openness * 100)}%`}
              onChange={(event) => commands.current?.seek(Number(event.target.value) / 100)} />
            <span className="product-model-preview-pose" role="status" aria-live="polite">{poseLabel}</span>
          </> : null}
          {extra}
        </div>
      </div>
    </TooltipProvider>
  );
}

function PreviewIconButton({ label, ...props }: ComponentProps<typeof Button> & { label: string }) {
  return <Tooltip><TooltipTrigger asChild><Button variant="outline" size="icon" aria-label={label} {...props} /></TooltipTrigger><TooltipContent>{label}</TooltipContent></Tooltip>;
}
