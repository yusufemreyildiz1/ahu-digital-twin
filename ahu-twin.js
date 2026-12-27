/**
 * AHU dijital ikiz motoru — Building Control içine monte edilir.
 * Sahne, fan/kasnak, serpantin tell-tale ve BMS simülasyonu burada yaşar.
 * Kontroller HTML'de kalır; bu dosya yalnızca 3D + state API sunar.
 */
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { CSS2DRenderer, CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";

const MODEL_URL = "./ahu.glb";
const SPIN_NAMES = new Set(["Fan_Cark", "Kasnak_fan", "Kasnak_motor"]);
const MAX_SPIN = 8.6;
const READY_TEXT = "AHU dijital ikiz · yörünge: sürükle · zoom: tekerlek";
const KP = 8;  // vana % / K
const KI = 4;  // vana % / (K·s)

function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
function approach(cur, tgt, step) {
  if (cur < tgt) return Math.min(tgt, cur + step);
  return Math.max(tgt, cur - step);
}

function createState() {
  return {
    cmd: {
      fanOn: true,
      fanSpeed: 72,
      heatValve: 78,
      coolValve: 15,
      damperOA: 45,
      damperEA: 40,
      damperMix: 30,
      supplySp: 22,
      roomSp: 23,
      humiditySp: 45,
      mode: "auto",
      season: "winter",
      occupied: true,
      scheduleOn: true
    },
    override: {},
    integral: 0,
    mon: {
      supplyTemp: 21.2,
      roomTemp: 22.6,
      returnTemp: 22.3,
      outsideTemp: 4.0,
      fanActual: 0,
      airflow: 0,
      ductPa: 0,
      humidity: 43,
      hotIn: 70,
      hotOut: 61,
      coolIn: 7,
      coolOut: 10,
      filterDirt: 16,
      runHours: 1247.2,
      energyKwh: 0.4,
      instKw: 0,
      eui: 1.7
    },
    alarm: { frost: false, vsd: false, filter: false, temp: false, acked: false }
  };
}

function createAhuTwin() {
  const twin = createState();
  const clock = new THREE.Clock();
  const _world = new THREE.Vector3();

  let scene = null;
  let camera = null;
  let renderer = null;
  let labelRenderer = null;
  let controls = null;
  let mixer = null;
  let host = null;
  let resizeObs = null;
  let raf = 0;
  let modelLoaded = false;
  let loadStarted = false;
  let modelRoot = null;
  let tickFn = null;
  let statusFn = null;

  const spinningParts = [];
  const circuits = [];
  const filterMeshes = [];

  function setStatus(msg) {
    if (statusFn) statusFn(msg);
  }

  function markOverride(key) {
    if (twin.cmd.mode === "auto") twin.override[key] = true;
  }

  function addPulleyMark(obj) {
    const mark = new THREE.Mesh(
      new THREE.BoxGeometry(0.28, 2.2, 0.42),
      new THREE.MeshStandardMaterial({ color: 0xffc107, roughness: 0.35, metalness: 0.15 })
    );
    mark.position.set(0.78, 0, 0);
    obj.add(mark);
  }

  function fitCameraToObject(object) {
    const center = new THREE.Box3().setFromObject(object).getCenter(new THREE.Vector3());
    object.position.sub(center);
    object.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(object);
    const target = box.getCenter(new THREE.Vector3());

    // Kutunun 8 köşesi de görünür alana girecek en kısa kamera mesafesi.
    const dir = new THREE.Vector3(0.56, 0.22, 0.8).normalize();
    const right = new THREE.Vector3(0, 1, 0).cross(dir).normalize();
    const up = new THREE.Vector3().crossVectors(dir, right);
    const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    // Sağdaki sıcaklık kartlarının kapladığı genişlik düşülür.
    const w = host.clientWidth, h = Math.max(host.clientHeight, 1);
    const visibleAspect = (w > 500 ? w - 200 : w) / h;
    let distance = 0;
    for (let i = 0; i < 8; i++) {
      const corner = new THREE.Vector3(
        i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z
      ).sub(target);
      const need = Math.max(Math.abs(corner.dot(up)) / tan, Math.abs(corner.dot(right)) / (tan * visibleAspect));
      distance = Math.max(distance, corner.dot(dir) + need * 1.06);
    }
    camera.near = Math.max(distance / 100, 0.01);
    camera.far = distance * 100;
    camera.updateProjectionMatrix();
    camera.position.copy(dir).multiplyScalar(distance).add(target);
    controls.target.copy(target);
    controls.update();
  }

  function makeClothStrip(color, width, length, segs) {
    const geo = new THREE.PlaneGeometry(width, length, 2, segs);
    geo.translate(0, -length / 2, 0);
    const mat = new THREE.MeshStandardMaterial({
      color, side: THREE.DoubleSide, transparent: true, opacity: 0.94,
      roughness: 0.55, metalness: 0.05, emissive: new THREE.Color(color), emissiveIntensity: 0.28
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.userData.base = Float32Array.from(geo.attributes.position.array);
    mesh.userData.length = length;
    return mesh;
  }

  function createShortStreamer(color, phase) {
    const group = new THREE.Group();
    const strip = makeClothStrip(color, 0.032, 0.56, 18);
    strip.userData.phase = phase;
    group.add(strip);
    group.add(new THREE.Mesh(
      new THREE.SphereGeometry(0.012, 8, 8),
      new THREE.MeshStandardMaterial({ color, roughness: 0.35, metalness: 0.15 })
    ));
    group.userData.strips = [strip];
    return group;
  }

  function placeTelltalesOnGrille(grille, color) {
    const box = new THREE.Box3().setFromObject(grille);
    const streamers = [];
    const x = box.max.x;
    for (let col = 0; col < 2; col++) {
      for (let row = 0; row < 5; row++) {
        const z = THREE.MathUtils.lerp(box.min.z + 0.08, box.max.z - 0.08, (col + 0.5) / 2);
        const y = THREE.MathUtils.lerp(box.min.y + 0.06, box.max.y - 0.05, (row + 0.5) / 5);
        const streamer = createShortStreamer(color, col * 1.1 + row * 0.7);
        streamer.position.set(x, y, z);
        scene.add(streamer);
        streamers.push(streamer);
      }
    }
    return streamers;
  }

  function waveStrip(mesh, power, time) {
    const t = clamp(power / 100, 0, 1);
    const amp = t * 0.04;
    const freq = 3 + t * 9;
    const phase = mesh.userData.phase || 0;
    const pos = mesh.geometry.attributes.position;
    const base = mesh.userData.base;
    const len = mesh.userData.length;
    for (let i = 0; i < pos.count; i++) {
      const along = clamp(-base[i * 3 + 1] / len, 0, 1);
      const env = along * along;
      pos.setXYZ(
        i,
        base[i * 3] + Math.sin(time * freq + along * 10 + phase) * amp * env,
        base[i * 3 + 1],
        base[i * 3 + 2] + Math.cos(time * freq * 0.65 + along * 6 + phase) * amp * 0.45 * env
      );
    }
    pos.needsUpdate = true;
    mesh.geometry.computeVertexNormals();
  }

  function updateStreamer(group, power, time) {
    group.rotation.z = clamp(power / 100, 0, 1) * Math.PI * 0.5;
    for (const strip of group.userData.strips) waveStrip(strip, power, time);
  }

  function createValvePanel(kind, initial) {
    const isHot = kind === "hot";
    const el = document.createElement("div");
    el.className = `valve-panel ${kind}`;
    const gradId = isHot ? "hotGrad" : "coldGrad";
    const clipId = isHot ? "hotClip" : "coldClip";
    el.innerHTML = `
      <div class="panel-kicker"><span>${isHot ? "SICAK SU" : "SOĞUK SU"}</span><i class="panel-dot"></i></div>
      <svg class="wedge" viewBox="0 0 120 72" aria-hidden="true">
        <defs>
          <linearGradient id="${gradId}" x1="0" y1="1" x2="1" y2="0">
            <stop offset="0%" stop-color="${isHot ? "#ff9f1c" : "#8CC0FF"}" />
            <stop offset="100%" stop-color="${isHot ? "#D64550" : "#2F6FDE"}" />
          </linearGradient>
          <clipPath id="${clipId}"><rect class="wedge-clip" x="0" y="0" width="0" height="72" /></clipPath>
        </defs>
        <path class="wedge-track" d="M6 66 L114 66 L114 10 Z" />
        <path class="wedge-fill" d="M6 66 L114 66 L114 10 Z" clip-path="url(#${clipId})" />
      </svg>
      <div class="panel-value">0.0<span>%</span></div>
      <input type="range" min="0" max="100" step="0.5" value="${initial}" />
    `;
    const slider = el.querySelector("input");
    slider.addEventListener("pointerdown", (e) => e.stopPropagation());
    return { el, slider, valueEl: el.querySelector(".panel-value"), clipRect: el.querySelector(".wedge-clip") };
  }

  function setCircuitPower(circuit, value) {
    circuit.power = clamp(Number(value), 0, 100);
    if (circuit.ui) {
      circuit.ui.valueEl.firstChild.textContent = circuit.power.toFixed(1);
      circuit.ui.clipRect.setAttribute("width", String(120 * (circuit.power / 100)));
      if (circuit.ui.slider.value !== String(circuit.power)) circuit.ui.slider.value = String(circuit.power);
      const lock = twin.cmd.mode !== "manual";
      circuit.ui.slider.disabled = lock;
      circuit.ui.el.classList.toggle("locked", lock);
    }
    if (circuit.coil?.material) circuit.coil.material.emissiveIntensity = 0.08 + circuit.power / 100 * 0.85;
    if (circuit.valve?.material) circuit.valve.material.emissiveIntensity = 0.12 + circuit.power / 100 * 0.7;
  }

  function tintMesh(mesh, hex) {
    if (!mesh?.isMesh || !mesh.material) return;
    const src = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    if (!src?.emissive) return;
    const mat = src.clone();
    mat.emissive = new THREE.Color(hex);
    mat.emissiveIntensity = 0.2;
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(() => mat) : mat;
  }

  function setupCircuit({ kind, valve, coil, grille, power }) {
    const ui = createValvePanel(kind, power);
    const label = new CSS2DObject(ui.el);
    const anchor = new THREE.Object3D();
    scene.add(anchor);
    anchor.add(label);
    const streamers = grille ? placeTelltalesOnGrille(grille, 0xffffff) : [];
    tintMesh(valve, kind === "hot" ? 0xff6a1a : 0x2aa8ff);
    tintMesh(coil, kind === "hot" ? 0xff3b00 : 0x0088ff);
    const circuit = { kind, power, valve, coil, grille, ui, anchor, streamers };
    ui.slider.addEventListener("input", () => {
      const v = Number(ui.slider.value);
      if (kind === "hot") { twin.cmd.heatValve = v; markOverride("heatValve"); }
      else { twin.cmd.coolValve = v; markOverride("coolValve"); }
      if (twin.cmd.mode !== "manual") twin.cmd.mode = "manual";
      setCircuitPower(circuit, v);
    });
    setCircuitPower(circuit, power);
    circuits.push(circuit);
  }

  function stepTwin(dt) {
    const c = twin.cmd;
    const m = twin.mon;

    if (c.mode === "off") {
      c.fanOn = false;
      c.heatValve = approach(c.heatValve, 0, 40 * dt);
      c.coolValve = approach(c.coolValve, 0, 40 * dt);
      c.fanSpeed = approach(c.fanSpeed, 0, 30 * dt);
    }

    const scheduled = !c.scheduleOn || c.occupied;
    if (c.mode === "auto") {
      if (!twin.override.fanOn) c.fanOn = scheduled;
      if (!twin.override.fanSpeed) c.fanSpeed = approach(c.fanSpeed, scheduled ? (c.occupied ? 75 : 35) : 0, 18 * dt);

      // İç sıcaklık hedefi → üfleme SP → vanalar (kaskad). İki vana birden açılmaz.
      const roomErr = c.roomSp - m.roomTemp;
      const supplyWant = clamp(c.roomSp + roomErr * 2.4, 12, 46);
      if (!twin.override.supplySp) c.supplySp = approach(c.supplySp, supplyWant, 10 * dt);
      const err = c.supplySp - m.supplyTemp;
      // PI: oransal kısım hızlı tepki verir, integral kalıcı sapmayı sıfırlar.
      // Fan durunca integral birikmesin (anti-windup).
      if (m.fanActual > 5) twin.integral = clamp(twin.integral + err * KI * dt, -100, 100);
      else twin.integral = 0;
      const demand = clamp(err * KP + twin.integral, -100, 100);
      const heatDemand = Math.max(demand, 0);
      const coolDemand = Math.max(-demand, 0);
      // Kilitleme: bir vana tam kapanmadan diğeri açılmaz.
      c.heatValve = approach(c.heatValve, c.coolValve > 0 ? 0 : heatDemand, 40 * dt);
      c.coolValve = approach(c.coolValve, c.heatValve > 0 ? 0 : coolDemand, 40 * dt);
      // Kışta taze hava ısıtmayı yer; otomatikte minimuma iner.
      if (!twin.override.damperOA) {
        const needHeat = roomErr > 0.3 || heatDemand > 1;
        const needCool = roomErr < -0.3 || coolDemand > 1;
        let oaTgt = 28;
        if (needHeat) oaTgt = c.season === "winter" ? 15 : 20;
        else if (needCool) oaTgt = c.season === "summer" ? 32 : 22;
        else if (c.season === "winter") oaTgt = 18;
        c.damperOA = approach(c.damperOA, oaTgt, 16 * dt);
      }
    }

    const targetFan = c.fanOn && !twin.alarm.vsd ? c.fanSpeed : 0;
    m.fanActual += (targetFan - m.fanActual) * (1 - Math.exp(-dt * 1.6));
    const fanF = m.fanActual / 100;

    m.outsideTemp += ((c.season === "winter" ? 3.5 : 31.5) - m.outsideTemp) * dt * 0.25;
    const mix = clamp(c.damperOA / 100, 0, 1);
    const mixed = m.outsideTemp * mix + m.returnTemp * (1 - mix);
    // Serpantin: tam açıkta ~30 K kazanç — oda üflemenin peşinden gidebilsin.
    const heat = (c.heatValve / 100) * 30 * (0.35 + 0.65 * Math.max(fanF, 0.15));
    const cool = (c.coolValve / 100) * 18 * (0.35 + 0.65 * Math.max(fanF, 0.15));
    const supplyTgt = mixed + heat - cool;
    m.supplyTemp += (supplyTgt - m.supplyTemp) * (1 - Math.exp(-dt * 0.7));

    // Enerji dengesi: üfleme (debi) asıl sürücü, kabuk kaybı ikincil.
    const airGain = 2.4 * Math.max(fanF, 0.12);
    const envLoss = 0.12;
    const internal = c.occupied ? 0.9 : 0.2;
    const roomEq = (airGain * m.supplyTemp + envLoss * m.outsideTemp + internal) / (airGain + envLoss);
    m.roomTemp += (roomEq - m.roomTemp) * (1 - Math.exp(-dt * 0.38));
    m.returnTemp = m.roomTemp - 0.35;

    m.hotIn = 68 + c.heatValve * 0.08;
    m.hotOut = m.hotIn - (c.heatValve / 100) * 11 * (0.3 + 0.7 * fanF);
    m.coolIn = 6.5;
    m.coolOut = m.coolIn + (c.coolValve / 100) * 6.5 * (0.3 + 0.7 * fanF);

    const damperOpen = (c.damperOA + c.damperEA) / 200;
    m.airflow = fanF * (0.35 + 0.65 * damperOpen) * 8600;
    m.ductPa = fanF * fanF * 420 * (1.2 - damperOpen * 0.35);
    m.humidity += ((c.humiditySp * 0.55 + 38 * 0.45) - m.humidity) * dt * 0.12;

    const fanKw = fanF ** 3 * 3.4;
    const heatKw = c.heatValve / 100 * 16;
    const coolKw = c.coolValve / 100 * 12;
    m.instKw = fanKw + heatKw + coolKw;
    m.energyKwh += m.instKw * dt / 3600;
    m.eui = 1.7 * (0.45 + 0.55 * (m.instKw / 18));
    if (c.fanOn && m.fanActual > 5) m.runHours += dt / 3600;
    m.filterDirt = clamp(m.filterDirt + fanF * dt * 0.06, 0, 100);

    // Donma: üfleme 5 °C altına inince alarm, 7 °C üstünde normale döner.
    twin.alarm.frost = c.fanOn && m.supplyTemp < (twin.alarm.frost ? 7 : 5);
    twin.alarm.filter = m.filterDirt > 35;
    twin.alarm.temp = Math.abs(m.roomTemp - c.roomSp) > 2.5;
    // Alarm bitince onay da sıfırlanır; sonraki alarm yeniden onay ister.
    if (!twin.alarm.frost && !twin.alarm.vsd && m.filterDirt <= 80) twin.alarm.acked = false;

    for (const mesh of filterMeshes) {
      if (!mesh.material?.color) continue;
      const d = m.filterDirt / 100;
      mesh.material.color.setRGB(0.62 - d * 0.38, 0.6 - d * 0.4, 0.58 - d * 0.32);
    }
  }

  function badge() {
    const a = twin.alarm;
    const dirt = twin.mon.filterDirt;
    if (twin.cmd.mode === "off") return { level: "off", text: "KAPALI" };
    if (a.frost || a.vsd || dirt > 80) return { level: "alarm", text: a.acked ? "ALARM · ACK" : "ALARM" };
    if (twin.cmd.mode === "manual") return { level: "warn", text: "MANUEL" };
    if (a.filter || a.temp || dirt > 35) return { level: "warn", text: "UYARI" };
    return { level: "ok", text: "NORMAL / OTO" };
  }

  function ensureScene() {
    if (scene) return;
    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x1a1a1a);
    camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
    camera.position.set(8, 4, 10);
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.domElement.style.display = "block";
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    labelRenderer = new CSS2DRenderer();
    labelRenderer.domElement.className = "label-layer";
    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    scene.add(new THREE.AmbientLight(0xffffff, 0.55));
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.15);
    keyLight.position.set(6, 10, 8);
    scene.add(keyLight);
    const fillLight = new THREE.DirectionalLight(0xc8d8ff, 0.45);
    fillLight.position.set(-8, 4, -6);
    scene.add(fillLight);
  }

  function loadModel() {
    if (loadStarted) return;
    loadStarted = true;
    setStatus("ahu.glb yükleniyor…");
    const loader = new GLTFLoader();
    loader.load(
      MODEL_URL,
      (gltf) => {
        const model = gltf.scene;
        modelRoot = model;
        scene.add(model);
        let hotValve = null, coldValve = null, hotCoil = null, coldCoil = null;
        let hotGrille = null, coldGrille = null;
        model.traverse((obj) => {
          const n = obj.name || "";
          if (SPIN_NAMES.has(n)) {
            obj.userData.spinAngle = 0;
            obj.userData.bindQuat = obj.quaternion.clone();
            if (n.startsWith("Kasnak_")) addPulleyMark(obj);
            spinningParts.push(obj);
          }
          if (n.startsWith("Filtre_") && obj.isMesh) {
            obj.material = obj.material.clone();
            filterMeshes.push(obj);
          }
          if (n.startsWith("Vana_Isitma")) hotValve = obj;
          if (n.startsWith("Vana_Sogutma")) coldValve = obj;
          if (n === "Isitma_serpantini") hotGrille = obj;
          if (n === "Sogutma_serpantini") coldGrille = obj;
          if (n.includes("serpantini_ic_renk") && !n.includes("Filtre")) {
            if (n.includes("Sogutma") || n.toLowerCase().includes("sogut")) coldCoil = obj;
            else hotCoil = obj;
          }
        });
        const otherClips = (gltf.animations || []).filter((clip) => (
          !clip.tracks.some((track) => SPIN_NAMES.has(track.name.split(".")[0]))
        ));
        if (otherClips.length) {
          mixer = new THREE.AnimationMixer(model);
          otherClips.forEach((clip) => mixer.clipAction(clip).setLoop(THREE.LoopRepeat, Infinity).play());
        }
        fitCameraToObject(model);
        if (hotValve) setupCircuit({ kind: "hot", valve: hotValve, coil: hotCoil, grille: hotCoil || hotGrille, power: twin.cmd.heatValve });
        if (coldValve) setupCircuit({ kind: "cold", valve: coldValve, coil: coldCoil, grille: coldCoil || coldGrille, power: twin.cmd.coolValve });
        modelLoaded = true;
        setStatus(READY_TEXT);
      },
      (xhr) => {
        if (xhr.total) setStatus(`Yükleniyor… ${Math.round(xhr.loaded / xhr.total * 100)}%`);
      },
      (err) => {
        console.error(err);
        setStatus("ahu.glb yüklenemedi — dosyayı proje kökünde tutun.");
      }
    );
  }

  function resize() {
    if (!renderer || !host || !camera) return;
    const w = Math.max(host.clientWidth, 1);
    const h = Math.max(host.clientHeight, 1);
    camera.aspect = w / h;
    // Sağdaki sıcaklık kartlarına yer açmak için model biraz solda durur.
    camera.setViewOffset(w, h, w > 500 ? 95 : 0, 0, w, h);
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
    if (labelRenderer) labelRenderer.setSize(w, h);
  }

  function loop() {
    raf = requestAnimationFrame(loop);
    const dt = Math.min(clock.getDelta(), 0.05);
    const t = clock.elapsedTime;
    stepTwin(dt);

    if (renderer && host && camera) {
      if (mixer) mixer.update(dt);
      const spin = (twin.mon.fanActual / 100) * MAX_SPIN;
      for (const part of spinningParts) {
        part.userData.spinAngle += spin * dt;
        part.quaternion.copy(part.userData.bindQuat);
        part.rotateY(part.userData.spinAngle);
      }
      const fanF = twin.mon.fanActual / 100;
      for (const c of circuits) {
        const valve = c.kind === "hot" ? twin.cmd.heatValve : twin.cmd.coolValve;
        setCircuitPower(c, valve);
        for (const s of c.streamers) updateStreamer(s, valve * fanF, t);
        if (c.valve && c.anchor) {
          c.valve.getWorldPosition(_world);
          const side = c.kind === "hot" ? -0.55 : 0.55;
          c.anchor.position.set(_world.x + side, _world.y + 0.22, _world.z + 0.22);
        }
      }
      controls.update();
      renderer.render(scene, camera);
      if (labelRenderer) labelRenderer.render(scene, camera);
    }

    if (tickFn) tickFn(twin, badge());
  }

  function mount(el, opts = {}) {
    if (!el) return;
    statusFn = opts.onStatus || statusFn;
    ensureScene();
    if (host && host !== el) {
      if (renderer.domElement.parentNode === host) host.removeChild(renderer.domElement);
      if (labelRenderer?.domElement.parentNode === host) host.removeChild(labelRenderer.domElement);
    }
    host = el;
    const statusEl = el.querySelector(".twin-status");
    el.insertBefore(renderer.domElement, statusEl || el.firstChild);
    if (labelRenderer) el.insertBefore(labelRenderer.domElement, statusEl || null);
    resize();
    if (resizeObs) resizeObs.disconnect();
    resizeObs = new ResizeObserver(() => resize());
    resizeObs.observe(el);
    loadModel();
    if (modelLoaded) setStatus(READY_TEXT);
    if (!raf) {
      clock.start();
      loop();
    }
  }

  function unmount() {
    if (resizeObs) { resizeObs.disconnect(); resizeObs = null; }
    if (renderer && renderer.domElement.parentNode) {
      renderer.domElement.parentNode.removeChild(renderer.domElement);
    }
    if (labelRenderer && labelRenderer.domElement.parentNode) {
      labelRenderer.domElement.parentNode.removeChild(labelRenderer.domElement);
    }
    host = null;
  }

  function setCmd(key, value) {
    if (!(key in twin.cmd)) return;
    twin.cmd[key] = value;
    if (key !== "mode") markOverride(key);
  }

  function setMon(key, value) {
    if (!(key in twin.mon)) return;
    twin.mon[key] = value;
    if (key === "roomTemp") twin.mon.returnTemp = value - 0.35;
  }

  function autoAdjust() {
    twin.override = {};
    twin.cmd.mode = "auto";
    twin.cmd.supplySp = twin.cmd.roomSp;
  }

  function release() {
    twin.override = {};
    twin.cmd.mode = "auto";
  }

  function ack() {
    twin.alarm.acked = true;
  }

  function resetCamera() {
    if (!modelRoot || !camera) return;
    fitCameraToObject(modelRoot);
  }

  return {
    mount,
    unmount,
    getState: () => twin,
    setCmd,
    setMon,
    autoAdjust,
    markOverride,
    release,
    ack,
    resetCamera,
    onTick(fn) { tickFn = fn; },
    badge
  };
}

const api = createAhuTwin();
window.AHUTwin = api;
window.dispatchEvent(new Event("ahu-twin-ready"));
