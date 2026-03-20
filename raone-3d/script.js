// ═══════════════════════════════════════════════════════════
//  Ra.One 3D — Hand Gesture Energy Blast (Three.js + MediaPipe)
// ═══════════════════════════════════════════════════════════

// ── THREE.JS IMPORTS ──
import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";

// ── MEDIAPIPE IMPORT ──
import {
    FilesetResolver,
    HandLandmarker,
} from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.9/vision_bundle.mjs";

// ── DOM ──
const video = document.getElementById("webcam");
const loadingEl = document.getElementById("loading");
const loadingText = document.getElementById("loading-text");
const flashEl = document.getElementById("flash");
const statusEls = {
    Left: document.getElementById("status-left"),
    Right: document.getElementById("status-right"),
};

// ── CONSTANTS ──
const EFFECT_Z = -3;          // z-plane where effects float
const CAMERA_FOV = 55;
const BLOOM_STRENGTH = 0.9;
const BLOOM_RADIUS = 0.3;
const BLOOM_THRESHOLD = 0.25;

const COLORS = {
    core: 0xffffff,
    inner: 0x4dd0e1,
    outer: 0x0097a7,
    lightning: 0x80deea,
    spark: 0xffeb3b,
};

// ── GLOBAL STATE ──
let handLandmarker = null;
let lastVideoTime = -1;
let renderer, camera, scene, composer;
let clock = new THREE.Clock();
let frameCount = 0;

// Per-hand state (keyed "Left" / "Right")
const hands = { Left: null, Right: null };

// Active energy balls flying toward camera
const energyBalls = [];

// ═══════════════════════════════════════════════════════════
//  PARTICLE SPRITE TEXTURE (generated at runtime)
// ═══════════════════════════════════════════════════════════
function makeParticleTexture() {
    const size = 64;
    const c = document.createElement("canvas");
    c.width = c.height = size;
    const g = c.getContext("2d");
    const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    grad.addColorStop(0, "rgba(255,255,255,1)");
    grad.addColorStop(0.25, "rgba(77,208,225,0.9)");
    grad.addColorStop(0.6, "rgba(0,151,167,0.3)");
    grad.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = grad;
    g.fillRect(0, 0, size, size);
    const tex = new THREE.CanvasTexture(c);
    tex.needsUpdate = true;
    return tex;
}

let particleTex;

// ═══════════════════════════════════════════════════════════
//  THREE.JS SCENE SETUP
// ═══════════════════════════════════════════════════════════
function initScene() {
    // Renderer — opaque black background; CSS mix-blend-mode:screen on the canvas
    // makes black invisible so the webcam video shows through underneath
    renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setClearColor(0x000000, 1);
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    document.body.appendChild(renderer.domElement);

    // Camera
    camera = new THREE.PerspectiveCamera(
        CAMERA_FOV,
        window.innerWidth / window.innerHeight,
        0.1,
        100
    );
    camera.position.set(0, 0, 0);

    // Scene — black background; screen blend mode makes black = transparent
    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x000000);

    scene.add(new THREE.AmbientLight(0xffffff, 0.5));

    // Post-processing
    composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));

    const bloom = new UnrealBloomPass(
        new THREE.Vector2(window.innerWidth, window.innerHeight),
        BLOOM_STRENGTH,
        BLOOM_RADIUS,
        BLOOM_THRESHOLD
    );
    composer.addPass(bloom);
    composer.addPass(new OutputPass());

    // Particle texture
    particleTex = makeParticleTexture();

    // Resize handler
    window.addEventListener("resize", onResize);
}

// ═══════════════════════════════════════════════════════════
//  COORDINATE MAPPING: MediaPipe → Three.js world
// ═══════════════════════════════════════════════════════════
function handToWorld(mpX, mpY) {
    const dist = Math.abs(EFFECT_Z);
    const vFov = THREE.MathUtils.degToRad(CAMERA_FOV);
    const visH = 2 * dist * Math.tan(vFov / 2);
    const visW = visH * camera.aspect;

    return new THREE.Vector3(
        ((1 - mpX) - 0.5) * visW,   // mirror X
        (0.5 - mpY) * visH,          // flip Y
        EFFECT_Z
    );
}

// ═══════════════════════════════════════════════════════════
//  HAND STATE — one instance per detected hand
// ═══════════════════════════════════════════════════════════
class HandState {
    constructor(label) {
        this.label = label;            // "Left" or "Right"
        this.gesture = "none";         // "none" | "charging" | "open"
        this.prevGesture = "none";
        this.charge = 0;
        this.palmPos = new THREE.Vector3();
        this.smoothPos = new THREE.Vector3();
        this.active = false;
        this.throwCooldown = 0;

        // ── Orb mesh (small — palm-sized) ──
        this.orbMat = new THREE.MeshStandardMaterial({
            color: COLORS.inner,
            emissive: COLORS.inner,
            emissiveIntensity: 1.2,
            transparent: true,
            opacity: 0,
        });
        this.orb = new THREE.Mesh(
            new THREE.IcosahedronGeometry(0.08, 3),
            this.orbMat
        );
        this.orb.visible = false;
        scene.add(this.orb);

        // ── Point light inside orb (subtle) ──
        this.orbLight = new THREE.PointLight(COLORS.inner, 0, 3);
        this.orb.add(this.orbLight);

        // ── Orbit particles ──
        this.particleCount = 60;
        const pGeo = new THREE.BufferGeometry();
        const pPos = new Float32Array(this.particleCount * 3);
        const pSizes = new Float32Array(this.particleCount);
        for (let i = 0; i < this.particleCount; i++) {
            pPos[i * 3] = pPos[i * 3 + 1] = pPos[i * 3 + 2] = 0;
            pSizes[i] = 0.03 + Math.random() * 0.05;
        }
        pGeo.setAttribute("position", new THREE.BufferAttribute(pPos, 3));
        pGeo.setAttribute("size", new THREE.BufferAttribute(pSizes, 1));

        this.particlesMat = new THREE.PointsMaterial({
            map: particleTex,
            size: 0.08,
            sizeAttenuation: true,
            transparent: true,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            color: COLORS.inner,
            opacity: 0,
        });
        this.particles = new THREE.Points(pGeo, this.particlesMat);
        this.particles.visible = false;
        scene.add(this.particles);

        // ── Lightning arcs ──
        this.lightningGroup = new THREE.Group();
        this.lightningGroup.visible = false;
        scene.add(this.lightningGroup);
    }

    update(landmarks, dt) {
        if (!landmarks) {
            this.active = false;
            this.gesture = "none";
            this.charge = Math.max(0, this.charge - dt * 3);
            this._updateVisuals(dt);
            return;
        }

        this.active = true;

        // Palm center from wrist (0) + middle-finger MCP (9)
        const w = landmarks[0];
        const m = landmarks[9];
        this.palmPos.copy(handToWorld(
            (w.x + m.x) / 2,
            (w.y + m.y) / 2
        ));

        // Smooth position
        this.smoothPos.lerp(this.palmPos, 0.35);

        // Finger count → gesture
        const fingers = this._countFingers(landmarks);
        this.prevGesture = this.gesture;

        if (fingers >= 4) {
            this.gesture = "open";
        } else if (fingers <= 3 && fingers >= 0) {
            this.gesture = "charging";
        }

        // Charge up while charging
        if (this.gesture === "charging") {
            this.charge = Math.min(1, this.charge + dt * 1.2);
        }

        // Throw on transition: charging → open
        if (this.throwCooldown > 0) this.throwCooldown -= dt;

        if (
            this.gesture === "open" &&
            this.prevGesture === "charging" &&
            this.charge > 0.25 &&
            this.throwCooldown <= 0
        ) {
            this._fireEnergyBall();
            this.throwCooldown = 0.45;
        }

        // Drain charge while open
        if (this.gesture === "open") {
            this.charge = Math.max(0, this.charge - dt * 2.5);
        }

        this._updateVisuals(dt);
    }

    // ── Finger extension check ──
    _countFingers(lm) {
        const wrist = lm[0];
        const tips = [8, 12, 16, 20];
        const mcps = [5, 9, 13, 17];
        let count = 0;
        for (let i = 0; i < 4; i++) {
            const tipD = Math.hypot(lm[tips[i]].x - wrist.x, lm[tips[i]].y - wrist.y);
            const mcpD = Math.hypot(lm[mcps[i]].x - wrist.x, lm[mcps[i]].y - wrist.y);
            if (tipD > mcpD + 0.06) count++;
        }
        // Thumb
        const thumbTip = lm[4];
        const thumbIP = lm[3];
        const thumbD = Math.hypot(thumbTip.x - wrist.x, thumbTip.y - wrist.y);
        const thumbIPD = Math.hypot(thumbIP.x - wrist.x, thumbIP.y - wrist.y);
        if (thumbD > thumbIPD + 0.04) count++;
        return count;
    }

    // ── Visual updates ──
    _updateVisuals(dt) {
        const show = this.active && this.charge > 0.05;
        this.orb.visible = show;
        this.particles.visible = show;
        this.lightningGroup.visible = show && this.charge > 0.15;

        if (!show) {
            this._updateStatus("none");
            return;
        }

        // Orb position & scale — kept to palm size
        const pulse = Math.sin(frameCount * 0.08) * 0.05 + 1;
        const scale = (0.6 + this.charge * 0.5) * pulse;
        this.orb.position.copy(this.smoothPos);
        this.orb.scale.setScalar(scale);
        this.orbMat.opacity = Math.min(1, this.charge * 1.5);
        this.orbMat.emissiveIntensity = 0.8 + this.charge * 1.5;
        this.orbLight.intensity = this.charge * 2.5;

        // Orbit particles — tight orbit around the palm
        const pAttr = this.particles.geometry.getAttribute("position");
        const arr = pAttr.array;
        const activeCount = Math.floor(this.particleCount * this.charge);
        for (let i = 0; i < this.particleCount; i++) {
            if (i < activeCount) {
                const angle = (i / activeCount) * Math.PI * 2 + frameCount * 0.03;
                const vAngle = (i * 2.39996) + frameCount * 0.022;
                const r = 0.08 + this.charge * 0.14 + Math.sin(frameCount * 0.04 + i) * 0.03;
                arr[i * 3]     = this.smoothPos.x + Math.cos(angle) * r * Math.cos(vAngle * 0.4);
                arr[i * 3 + 1] = this.smoothPos.y + Math.sin(vAngle) * r * 0.5;
                arr[i * 3 + 2] = this.smoothPos.z + Math.sin(angle) * r * 0.4;
            } else {
                arr[i * 3] = arr[i * 3 + 1] = arr[i * 3 + 2] = -9999;
            }
        }
        pAttr.needsUpdate = true;
        this.particlesMat.opacity = this.charge * 0.6;

        // Lightning arcs
        this._rebuildLightning();

        // Status indicator
        if (this.gesture === "charging" && this.charge > 0.2) {
            this._updateStatus("charging");
        } else {
            this._updateStatus("none");
        }
    }

    _rebuildLightning() {
        // Remove old
        while (this.lightningGroup.children.length) {
            const child = this.lightningGroup.children[0];
            child.geometry.dispose();
            child.material.dispose();
            this.lightningGroup.remove(child);
        }

        const boltCount = Math.floor(3 + this.charge * 4);
        const maxLen = 0.1 + this.charge * 0.2;
        const pos = this.smoothPos;

        for (let b = 0; b < boltCount; b++) {
            const angle = (b / boltCount) * Math.PI * 2 + Math.random() * 0.5;
            const phi = (Math.random() - 0.5) * Math.PI;
            const dir = new THREE.Vector3(
                Math.cos(angle) * Math.cos(phi),
                Math.sin(phi),
                Math.sin(angle) * Math.cos(phi) * 0.5
            );

            const segments = 3 + Math.floor(Math.random() * 2);
            const points = [pos.clone()];
            let cur = pos.clone();

            for (let s = 0; s < segments; s++) {
                const step = dir.clone().multiplyScalar(maxLen / segments);
                const jitter = new THREE.Vector3(
                    (Math.random() - 0.5) * 0.08,
                    (Math.random() - 0.5) * 0.08,
                    (Math.random() - 0.5) * 0.05
                );
                cur = cur.clone().add(step).add(jitter);
                points.push(cur);
            }

            const geo = new THREE.BufferGeometry().setFromPoints(points);

            // Glow layer
            const glowMat = new THREE.LineBasicMaterial({
                color: COLORS.lightning,
                transparent: true,
                opacity: this.charge * 0.4,
                linewidth: 1,
            });
            this.lightningGroup.add(new THREE.Line(geo, glowMat));

            // Core layer (bright white)
            const coreMat = new THREE.LineBasicMaterial({
                color: COLORS.core,
                transparent: true,
                opacity: this.charge * 0.7,
                linewidth: 1,
            });
            this.lightningGroup.add(new THREE.Line(geo.clone(), coreMat));
        }
    }

    _fireEnergyBall() {
        const ball = new EnergyBall(this.smoothPos.clone(), this.charge);
        energyBalls.push(ball);

        // Screen flash
        flashEl.classList.add("active");
        setTimeout(() => flashEl.classList.remove("active"), 120);

        // Camera shake (subtle)
        cameraShake = 0.15;

        // Status
        this._updateStatus("blast");
        setTimeout(() => this._updateStatus("none"), 500);
    }

    _updateStatus(state) {
        const el = statusEls[this.label];
        if (!el) return;
        if (state === "charging") {
            el.textContent = this.charge > 0.7 ? "CHARGED" : "CHARGING";
            el.className = "status visible charging";
        } else if (state === "blast") {
            el.textContent = "BLAST!";
            el.className = "status visible blast";
        } else {
            el.className = "status";
        }
    }

    dispose() {
        scene.remove(this.orb);
        scene.remove(this.particles);
        scene.remove(this.lightningGroup);
        this.orb.geometry.dispose();
        this.orbMat.dispose();
        this.particles.geometry.dispose();
        this.particlesMat.dispose();
    }
}

// ═══════════════════════════════════════════════════════════
//  ENERGY BALL — blue fireball thrown toward camera
// ═══════════════════════════════════════════════════════════
class EnergyBall {
    constructor(origin, charge) {
        this.alive = true;
        this.age = 0;
        this.maxAge = 80;
        this.charge = charge;
        this.group = new THREE.Group();
        this.group.position.copy(origin);
        scene.add(this.group);

        // Inner bright core
        this.coreMat = new THREE.MeshStandardMaterial({
            color: 0xffffff,
            emissive: 0xffffff,
            emissiveIntensity: 2,
            transparent: true,
            opacity: 1,
        });
        this.core = new THREE.Mesh(
            new THREE.IcosahedronGeometry(0.04, 3),
            this.coreMat
        );
        this.group.add(this.core);

        // Outer blue energy shell
        this.shellMat = new THREE.MeshStandardMaterial({
            color: COLORS.inner,
            emissive: COLORS.outer,
            emissiveIntensity: 1.5,
            transparent: true,
            opacity: 0.6,
        });
        this.shell = new THREE.Mesh(
            new THREE.IcosahedronGeometry(0.07 + charge * 0.03, 2),
            this.shellMat
        );
        this.group.add(this.shell);

        // Subtle point light
        this.light = new THREE.PointLight(COLORS.inner, 2 + charge * 3, 5);
        this.group.add(this.light);

        // Velocity: toward camera (+Z) angled slightly toward screen center
        const toCenter = new THREE.Vector3(-origin.x * 0.25, -origin.y * 0.25, 1).normalize();
        this.velocity = toCenter.multiplyScalar(0.14 + charge * 0.06);

        // Trail particles (ring buffer)
        this.trailCount = 40;
        const tPos = new Float32Array(this.trailCount * 3);
        const tColors = new Float32Array(this.trailCount * 3);
        for (let i = 0; i < this.trailCount; i++) {
            tPos[i * 3] = tPos[i * 3 + 1] = tPos[i * 3 + 2] = -9999;
            // Vary trail color: white core → cyan → deep blue
            const t = i / this.trailCount;
            tColors[i * 3]     = 0.3 + t * 0.7;   // R
            tColors[i * 3 + 1] = 0.7 + t * 0.3;   // G
            tColors[i * 3 + 2] = 0.85 + t * 0.15;  // B
        }
        const tGeo = new THREE.BufferGeometry();
        tGeo.setAttribute("position", new THREE.BufferAttribute(tPos, 3));
        tGeo.setAttribute("color", new THREE.BufferAttribute(tColors, 3));
        this.trailMat = new THREE.PointsMaterial({
            map: particleTex,
            size: 0.1,
            sizeAttenuation: true,
            transparent: true,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            vertexColors: true,
            opacity: 0.6,
        });
        this.trail = new THREE.Points(tGeo, this.trailMat);
        scene.add(this.trail);
        this.trailHead = 0;

        // Mini lightning arcs on the fireball (3 bolts)
        this.boltGroup = new THREE.Group();
        this.group.add(this.boltGroup);
    }

    update() {
        this.age++;
        const progress = this.age / this.maxAge;

        // Move
        this.group.position.add(this.velocity);
        this.velocity.z *= 1.025;

        // Subtle growth as it approaches
        const s = 1 + this.age * 0.015;
        this.group.scale.setScalar(s);

        // Rotate shell for fiery look
        this.shell.rotation.x += 0.12;
        this.shell.rotation.y += 0.15;
        this.core.rotation.z -= 0.1;

        // Pulse the core
        const corePulse = 0.9 + Math.sin(this.age * 0.4) * 0.1;
        this.core.scale.setScalar(corePulse);

        // Trail: add position to ring buffer
        const tArr = this.trail.geometry.getAttribute("position").array;
        const idx = this.trailHead * 3;
        const p = this.group.position;
        tArr[idx]     = p.x + (Math.random() - 0.5) * 0.04;
        tArr[idx + 1] = p.y + (Math.random() - 0.5) * 0.04;
        tArr[idx + 2] = p.z - 0.05;
        this.trail.geometry.getAttribute("position").needsUpdate = true;
        this.trailHead = (this.trailHead + 1) % this.trailCount;

        // Rebuild mini lightning on the ball (flickering)
        this._rebuildBolts();

        // Fade out in last 25%
        if (progress > 0.75) {
            const fade = 1 - (progress - 0.75) / 0.25;
            this.coreMat.opacity = fade;
            this.shellMat.opacity = 0.6 * fade;
            this.light.intensity = (2 + this.charge * 3) * fade;
            this.trailMat.opacity = 0.6 * fade;
        }

        if (this.age >= this.maxAge || this.group.position.z > 4) {
            this.alive = false;
            this.dispose();
        }
    }

    _rebuildBolts() {
        while (this.boltGroup.children.length) {
            const c = this.boltGroup.children[0];
            c.geometry.dispose();
            c.material.dispose();
            this.boltGroup.remove(c);
        }
        for (let b = 0; b < 3; b++) {
            const angle = Math.random() * Math.PI * 2;
            const phi = (Math.random() - 0.5) * Math.PI;
            const len = 0.06 + Math.random() * 0.06;
            const pts = [new THREE.Vector3(0, 0, 0)];
            let cur = new THREE.Vector3(0, 0, 0);
            for (let s = 0; s < 3; s++) {
                cur = cur.clone().add(new THREE.Vector3(
                    Math.cos(angle) * Math.cos(phi) * (len / 3) + (Math.random() - 0.5) * 0.03,
                    Math.sin(phi) * (len / 3) + (Math.random() - 0.5) * 0.03,
                    Math.sin(angle) * (len / 3) * 0.5 + (Math.random() - 0.5) * 0.02
                ));
                pts.push(cur);
            }
            const geo = new THREE.BufferGeometry().setFromPoints(pts);
            const mat = new THREE.LineBasicMaterial({
                color: Math.random() > 0.5 ? COLORS.lightning : COLORS.core,
                transparent: true,
                opacity: 0.6,
            });
            this.boltGroup.add(new THREE.Line(geo, mat));
        }
    }

    dispose() {
        scene.remove(this.group);
        scene.remove(this.trail);
        this.core.geometry.dispose();
        this.coreMat.dispose();
        this.shell.geometry.dispose();
        this.shellMat.dispose();
        this.trail.geometry.dispose();
        this.trailMat.dispose();
        while (this.boltGroup.children.length) {
            const c = this.boltGroup.children[0];
            c.geometry.dispose();
            c.material.dispose();
            this.boltGroup.remove(c);
        }
        if (this.light) this.light.dispose();
    }
}

// ═══════════════════════════════════════════════════════════
//  CAMERA SHAKE
// ═══════════════════════════════════════════════════════════
let cameraShake = 0;

function applyCameraShake() {
    if (cameraShake > 0.01) {
        camera.position.x = (Math.random() - 0.5) * cameraShake * 0.1;
        camera.position.y = (Math.random() - 0.5) * cameraShake * 0.1;
        cameraShake *= 0.88;
    } else {
        camera.position.x = 0;
        camera.position.y = 0;
        cameraShake = 0;
    }
}

// ═══════════════════════════════════════════════════════════
//  MEDIAPIPE INITIALIZATION
// ═══════════════════════════════════════════════════════════
async function initMediaPipe() {
    const vision = await FilesetResolver.forVisionTasks(
        "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.9/wasm"
    );
    handLandmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: {
            modelAssetPath:
                "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
            delegate: "GPU",
        },
        runningMode: "VIDEO",
        numHands: 2,
    });
}

// ═══════════════════════════════════════════════════════════
//  WEBCAM
// ═══════════════════════════════════════════════════════════
async function initWebcam() {
    const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: "user" },
    });
    video.srcObject = stream;
    return new Promise((resolve) => {
        video.onloadedmetadata = () => {
            video.play();
            resolve();
        };
    });
}

// ═══════════════════════════════════════════════════════════
//  PROCESS HAND RESULTS
// ═══════════════════════════════════════════════════════════
function processHands(results) {
    // Build a map of handedness → landmarks
    const detected = {};
    if (results.landmarks && results.handedness) {
        for (let i = 0; i < results.landmarks.length; i++) {
            // MediaPipe returns handedness from the camera's perspective;
            // since we mirror the video, swap Left↔Right so it matches visually
            const rawLabel = results.handedness[i][0].categoryName;
            const label = rawLabel === "Left" ? "Right" : "Left";
            detected[label] = results.landmarks[i];
        }
    }

    const dt = clock.getDelta() || 0.016;

    for (const label of ["Left", "Right"]) {
        if (!hands[label]) hands[label] = new HandState(label);
        hands[label].update(detected[label] || null, dt);
    }
}

// ═══════════════════════════════════════════════════════════
//  RESIZE
// ═══════════════════════════════════════════════════════════
function onResize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
    composer.setSize(w, h);
}

// ═══════════════════════════════════════════════════════════
//  RENDER LOOP
// ═══════════════════════════════════════════════════════════
function render() {
    requestAnimationFrame(render);
    frameCount++;

    // Detect hands
    if (video.currentTime !== lastVideoTime && handLandmarker) {
        lastVideoTime = video.currentTime;
        const results = handLandmarker.detectForVideo(video, performance.now());
        processHands(results);
    }

    // Update energy balls
    for (let i = energyBalls.length - 1; i >= 0; i--) {
        energyBalls[i].update();
        if (!energyBalls[i].alive) energyBalls.splice(i, 1);
    }

    applyCameraShake();

    composer.render();
}

// ═══════════════════════════════════════════════════════════
//  INIT
// ═══════════════════════════════════════════════════════════
async function init() {
    // file:// guard
    if (window.location.protocol === "file:") {
        loadingText.innerHTML = `
            Camera requires a local server.<br><br>
            <b>Option 1:</b> Right-click <code>index.html</code> → Open with Live Server<br><br>
            <b>Option 2:</b> Double-click <code>OPEN_ME.command</code><br><br>
            <b>Option 3:</b> Terminal → <code>python3 -m http.server 8080</code><br>
            Then open <a href="http://localhost:8080/raone-3d/" style="color:#4dd0e1">localhost:8080/raone-3d/</a>
        `;
        return;
    }

    loadingText.textContent = "Allow camera access...";
    try {
        await initWebcam();
    } catch (e) {
        loadingText.textContent = "Camera access denied. Please allow camera and reload.";
        return;
    }

    loadingText.textContent = "Loading hand tracking model...";
    try {
        await initMediaPipe();
    } catch (e) {
        loadingText.textContent = "Failed to load hand tracking. Please refresh.";
        console.error(e);
        return;
    }

    loadingText.textContent = "Setting up 3D scene...";
    initScene();

    // Hide loading
    loadingEl.classList.add("hidden");

    // Go
    render();
    console.log("Ra.One 3D ready — show your hands!");
}

init();
