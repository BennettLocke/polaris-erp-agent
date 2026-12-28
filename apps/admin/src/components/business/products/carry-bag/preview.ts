import { Box3, BufferGeometry, Group, LineBasicMaterial, LineLoop, MathUtils, PerspectiveCamera, Scene, Vector3 } from "three";
import type { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { createModelResources } from "../product-model-preview.helpers";
import { contactShadow } from "../global-lights";
import { frameBounds } from "../studio-render";
import { bagDimensions, createPaperBag, type BagSettings, type ClosedBox } from "./paper-bag.js";

export function bagPreview(source: ClosedBox, model: Group, bounds: Box3, scene: Scene,
  camera: PerspectiveCamera, controls: OrbitControls) {
  const scale = model.scale.x / 1000;
  let bag: ReturnType<typeof createPaperBag> | undefined;
  let contact: ReturnType<typeof contactShadow> | undefined;
  let previous: BagSettings | undefined;
  let saved: { position: Vector3; target: Vector3; aspect: number } | undefined;
  let envelope = bounds;
  let yaw = 0, pitch = 0;
  const fit = () => frameBounds(envelope, camera.aspect, pitch);

  function release() {
    if (!bag) return;
    bag.group.removeFromParent();
    const resources = createModelResources(bag.borrowed);
    resources.track(bag.group);
    resources.dispose();
    contact = undefined;
    bag = undefined;
  }

  function setCamera(position: Vector3, target: Vector3, frame: ReturnType<typeof fit>) {
    controls.enableDamping = false;
    controls.update(0);
    camera.far = frame.far;
    camera.updateProjectionMatrix();
    controls.maxDistance = frame.distance * 8;
    controls.target.copy(target);
    camera.position.copy(position);
    controls.update(0);
    controls.enableDamping = true;
  }

  function reset() {
    const frame = fit();
    setCamera(new Vector3().setFromSphericalCoords(frame.distance, Math.PI / 2 - pitch, yaw), new Vector3(), frame);
  }

  function leave(boxPitch: number) {
    if (!saved) return;
    release();
    model.visible = true;
    model.position.set(0, 0, 0);
    const frame = frameBounds(bounds, camera.aspect, boxPitch);
    const ratio = frame.distance / frameBounds(bounds, saved.aspect, boxPitch).distance;
    setCamera(saved.position.sub(saved.target).multiplyScalar(ratio).add(saved.target), saved.target, frame);
    saved = previous = undefined;
  }

  function paint() {
    if (!bag || !previous) return;
    const { finish, strap, body } = previous;
    const custom = finish.mode === "custom" || !source.cover;
    const ink = custom ? body : source.cover?.color;
    bag.color(ink ?? "#af0007", strap.color, strap.metal);
    if (custom) {
      bag.paper.roughness = bag.fold.roughness = finish.roughness;
      bag.paper.metalness = bag.fold.metalness = finish.metalness;
    }
  }

  function show(settings: BagSettings) {
    if (previous === settings) return;
    const { view, extra, strap } = settings;
    const finish = source.cover ? settings.finish : { ...settings.finish, mode: "custom" as const };
    const single = view === "bag";
    const dimensions = bagDimensions(source.size, extra);
    const old = previous;
    const before = fit().distance;
    saved ??= { position: camera.position.clone(), target: controls.target.clone(), aspect: camera.aspect };
    if (old?.extra !== extra || old.strap.type !== strap.type || old.strap.width !== strap.width ||
        old.strap.length !== strap.length || old.finish.mode !== settings.finish.mode) release();
    const reframe = !bag || old?.view !== view;
    if (!bag) {
      bag = createPaperBag(dimensions, extra, { source, strap, finish });
      contact = contactShadow(dimensions.width, dimensions.depth);
      scene.add(bag.group);
    }
    if (reframe || previous?.margins !== settings.margins) {
      const [t,r,b,l]=settings.margins;
      const w=dimensions.width/2, h=dimensions.height/2;
      for (const side of ["正面设计区域","背面设计区域"]) {
        const panel=bag.group.getObjectByName(side)!;
        let border=panel.getObjectByName("留白") as LineLoop | undefined;
        if(!border){
          border=new LineLoop(new BufferGeometry(),new LineBasicMaterial({color:0x00e8f5,toneMapped:false}));
          border.name="留白";
          panel.add(border);
        }
        border.visible=2*w-l-r>=1 && 2*h-t-b>=1;
        border.geometry.setFromPoints([new Vector3(l-w,h-t,.1),new Vector3(w-r,h-t,.1),
          new Vector3(w-r,b-h,.1),new Vector3(l-w,b-h,.1)]);
        border.geometry.computeBoundingSphere();
      }
    }
    previous = settings;
    paint();
    if (!reframe) return;

    // Keep the entire animated lid envelope clear and both bases on the same plane.
    const { group } = bag;
    group.scale.setScalar(scale);
    group.rotation.y = single ? 0 : Math.PI / 10;
    group.position.set(0, bounds.min.y, 0);
    if (!single) {
      const span = dimensions.width * Math.cos(group.rotation.y) + dimensions.depth * Math.sin(group.rotation.y);
      group.position.x = bounds.max.x + (span / 2 + source.size.length * .16) * scale;
      group.position.z = bounds.max.z * .78;
    }
    model.visible = !single;
    contact?.removeFromParent();
    envelope = new Box3().setFromObject(group);
    if (contact) group.add(contact);
    if (!single) envelope.union(bounds);
    const offset = envelope.getCenter(new Vector3()).negate();
    group.position.add(offset);
    model.position.copy(offset);
    envelope.translate(offset);
    yaw = MathUtils.degToRad(single ? 149 : 161);
    pitch = MathUtils.degToRad(single ? 13 : 18);
    if (old?.view !== view) return reset();
    const next = fit();
    const position = camera.position.clone().sub(controls.target).multiplyScalar(next.distance / before).add(controls.target);
    setCamera(position, controls.target.clone(), next);
  }
  return {
    show, paint, reset, leave, release, fit,
    get active() { return !!previous; },
    get envelope() { return envelope; },
  };
}
