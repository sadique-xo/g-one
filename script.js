/**
 * G.ONE ENERGY BLAST - Hand Gesture Visual Effects
 * 
 * Uses MediaPipe Hands to detect palm and trigger:
 * - Glowing energy orb at palm center
 * - Lightning crackling effects
 * - Particle blast on forward thrust
 */

// ============================================
// MEDIAPIPE IMPORTS (CDN)
// ============================================
import {
    FilesetResolver,
    HandLandmarker
} from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.9/vision_bundle.mjs";

// ============================================
// DOM ELEMENTS
// ============================================
const video = document.getElementById("webcam");
const canvas = document.getElementById("canvas");
const ctx = canvas.getContext("2d");
const loadingEl = document.getElementById("loading");
const statusEl = document.getElementById("status");

// ============================================
// CONFIGURATION
// ============================================
const CONFIG = {
    // Orb settings
    orbBaseRadius: 30,
    orbMaxRadius: 80,
    orbPulseSpeed: 0.08,
    
    // Lightning settings
    lightningBolts: 8,
    lightningLength: 60,
    lightningWidth: 2,
    
    // Particle settings
    maxParticles: 200,
    particleSpeed: 15,
    particleLife: 60,
    
    // Detection thresholds
    palmOpenThreshold: 0.15,
    thrustVelocityThreshold: 0.03,
    thrustCooldown: 500,
    
    // Colors (blue-dominant with white core)
    colors: {
        core: "#ffffff",
        inner: "#4dd0e1",
        outer: "#0097a7",
        lightning: "#80deea",
        spark: "#ffeb3b"
    }
};

// ============================================
// STATE
// ============================================
let handLandmarker = null;
let lastVideoTime = -1;
let animationId = null;
let particles = [];
let time = 0;

// Hand tracking state
let palmCenter = null;
let isPalmOpen = false;
let chargeLevel = 0;
let lastPalmZ = 0;
let palmVelocityZ = 0;
let lastThrustTime = 0;

// Smoothing for palm position
let smoothPalmX = 0;
let smoothPalmY = 0;
const smoothingFactor = 0.3;

// ============================================
// MEDIAPIPE INITIALIZATION
// ============================================
async function initMediaPipe() {
    try {
        const vision = await FilesetResolver.forVisionTasks(
            "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.9/wasm"
        );
        
        handLandmarker = await HandLandmarker.createFromOptions(vision, {
            baseOptions: {
                modelAssetPath: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
                delegate: "GPU"
            },
            runningMode: "VIDEO",
            numHands: 1
        });
        
        console.log("MediaPipe Hand Landmarker ready");
        return true;
    } catch (error) {
        console.error("Failed to initialize MediaPipe:", error);
        return false;
    }
}

// ============================================
// WEBCAM SETUP
// ============================================
async function initWebcam() {
    try {
        const stream = await navigator.mediaDevices.getUserMedia({
            video: {
                width: { ideal: 1280 },
                height: { ideal: 720 },
                facingMode: "user"
            }
        });
        
        video.srcObject = stream;
        
        return new Promise((resolve) => {
            video.onloadedmetadata = () => {
                video.play();
                canvas.width = video.videoWidth;
                canvas.height = video.videoHeight;
                resolve(true);
            };
        });
    } catch (error) {
        console.error("Webcam access denied:", error);
        loadingEl.querySelector("p").textContent = "Camera access denied. Please allow camera.";
        return false;
    }
}

// ============================================
// HAND DETECTION & GESTURE RECOGNITION
// ============================================
function processHandLandmarks(landmarks) {
    if (!landmarks || landmarks.length === 0) {
        palmCenter = null;
        isPalmOpen = false;
        chargeLevel = Math.max(0, chargeLevel - 0.05);
        return;
    }
    
    const hand = landmarks[0];
    
    // Palm center is approximately at landmark 9 (middle finger base)
    // Average of wrist (0) and middle finger MCP (9) for better center
    const wrist = hand[0];
    const middleMCP = hand[9];
    
    const rawPalmX = (wrist.x + middleMCP.x) / 2;
    const rawPalmY = (wrist.y + middleMCP.y) / 2;
    const palmZ = (wrist.z + middleMCP.z) / 2;
    
    // Smooth palm position
    smoothPalmX = smoothPalmX + (rawPalmX - smoothPalmX) * smoothingFactor;
    smoothPalmY = smoothPalmY + (rawPalmY - smoothPalmY) * smoothingFactor;
    
    // Convert to canvas coordinates (mirrored)
    palmCenter = {
        x: (1 - smoothPalmX) * canvas.width,
        y: smoothPalmY * canvas.height,
        z: palmZ
    };
    
    // Calculate Z velocity (forward thrust detection)
    palmVelocityZ = lastPalmZ - palmZ;
    lastPalmZ = palmZ;
    
    // Check if palm is open (fingers extended)
    isPalmOpen = checkPalmOpen(hand);
    
    // Update charge level based on palm openness and z-position
    if (isPalmOpen) {
        // Z is negative when closer to camera
        const zFactor = Math.max(0, Math.min(1, -palmZ * 5 + 0.5));
        chargeLevel = Math.min(1, chargeLevel + 0.03 + zFactor * 0.02);
    } else {
        chargeLevel = Math.max(0, chargeLevel - 0.05);
    }
    
    // Detect thrust (quick forward motion)
    const now = Date.now();
    if (palmVelocityZ > CONFIG.thrustVelocityThreshold && 
        chargeLevel > 0.3 && 
        now - lastThrustTime > CONFIG.thrustCooldown) {
        triggerBlast();
        lastThrustTime = now;
    }
}

function checkPalmOpen(hand) {
    // Check if fingers are extended by comparing fingertip to MCP distance
    // Landmarks: thumb tip (4), index tip (8), middle tip (12), ring tip (16), pinky tip (20)
    // MCP joints: index (5), middle (9), ring (13), pinky (17)
    
    const fingerTips = [8, 12, 16, 20];
    const fingerMCPs = [5, 9, 13, 17];
    const wrist = hand[0];
    
    let extendedCount = 0;
    
    for (let i = 0; i < 4; i++) {
        const tip = hand[fingerTips[i]];
        const mcp = hand[fingerMCPs[i]];
        
        // Finger is extended if tip is further from wrist than MCP
        const tipDist = Math.hypot(tip.x - wrist.x, tip.y - wrist.y);
        const mcpDist = Math.hypot(mcp.x - wrist.x, mcp.y - wrist.y);
        
        if (tipDist > mcpDist + CONFIG.palmOpenThreshold) {
            extendedCount++;
        }
    }
    
    // Palm is open if at least 3 fingers are extended
    return extendedCount >= 3;
}

// ============================================
// PARTICLE SYSTEM
// ============================================
class Particle {
    constructor(x, y, targetX, targetY, color) {
        this.x = x;
        this.y = y;
        this.startX = x;
        this.startY = y;
        
        // Direction toward target (center of screen)
        const angle = Math.atan2(targetY - y, targetX - x);
        const speed = CONFIG.particleSpeed * (0.5 + Math.random() * 0.5);
        
        this.vx = Math.cos(angle) * speed + (Math.random() - 0.5) * 4;
        this.vy = Math.sin(angle) * speed + (Math.random() - 0.5) * 4;
        
        this.life = CONFIG.particleLife;
        this.maxLife = CONFIG.particleLife;
        this.size = 2 + Math.random() * 4;
        this.color = color;
        
        // Trail
        this.trail = [];
        this.trailLength = 8;
    }
    
    update() {
        // Store trail position
        this.trail.push({ x: this.x, y: this.y });
        if (this.trail.length > this.trailLength) {
            this.trail.shift();
        }
        
        // Move particle
        this.x += this.vx;
        this.y += this.vy;
        
        // Slight deceleration
        this.vx *= 0.98;
        this.vy *= 0.98;
        
        this.life--;
        return this.life > 0;
    }
    
    draw(ctx) {
        const alpha = this.life / this.maxLife;
        
        // Draw trail
        for (let i = 0; i < this.trail.length; i++) {
            const t = this.trail[i];
            const trailAlpha = (i / this.trail.length) * alpha * 0.5;
            ctx.beginPath();
            ctx.arc(t.x, t.y, this.size * 0.5, 0, Math.PI * 2);
            ctx.fillStyle = `rgba(77, 208, 225, ${trailAlpha})`;
            ctx.fill();
        }
        
        // Draw particle with glow
        ctx.save();
        ctx.globalAlpha = alpha;
        
        // Outer glow
        const gradient = ctx.createRadialGradient(
            this.x, this.y, 0,
            this.x, this.y, this.size * 3
        );
        gradient.addColorStop(0, this.color);
        gradient.addColorStop(0.3, "rgba(77, 208, 225, 0.5)");
        gradient.addColorStop(1, "transparent");
        
        ctx.beginPath();
        ctx.arc(this.x, this.y, this.size * 3, 0, Math.PI * 2);
        ctx.fillStyle = gradient;
        ctx.fill();
        
        // Core
        ctx.beginPath();
        ctx.arc(this.x, this.y, this.size, 0, Math.PI * 2);
        ctx.fillStyle = "#ffffff";
        ctx.fill();
        
        ctx.restore();
    }
}

function triggerBlast() {
    if (!palmCenter) return;
    
    // Show blast status
    statusEl.textContent = "BLAST!";
    statusEl.className = "visible blast";
    setTimeout(() => {
        statusEl.className = "";
    }, 500);
    
    // Screen center (target for particles)
    const targetX = canvas.width / 2;
    const targetY = canvas.height / 2;
    
    // Spawn particles from palm
    const particleCount = 30 + Math.floor(chargeLevel * 40);
    const colors = [
        CONFIG.colors.core,
        CONFIG.colors.inner,
        CONFIG.colors.lightning,
        CONFIG.colors.spark
    ];
    
    for (let i = 0; i < particleCount; i++) {
        const angle = Math.random() * Math.PI * 2;
        const dist = Math.random() * 30;
        const x = palmCenter.x + Math.cos(angle) * dist;
        const y = palmCenter.y + Math.sin(angle) * dist;
        const color = colors[Math.floor(Math.random() * colors.length)];
        
        particles.push(new Particle(x, y, targetX, targetY, color));
    }
    
    // Limit total particles
    if (particles.length > CONFIG.maxParticles) {
        particles = particles.slice(-CONFIG.maxParticles);
    }
    
    // Reset charge after blast
    chargeLevel = 0;
}

// ============================================
// RENDERING - ENERGY ORB
// ============================================
function drawEnergyOrb(x, y, charge) {
    const baseRadius = CONFIG.orbBaseRadius;
    const maxRadius = CONFIG.orbMaxRadius;
    
    // Pulsing effect
    const pulse = Math.sin(time * CONFIG.orbPulseSpeed) * 0.2 + 1;
    const radius = (baseRadius + (maxRadius - baseRadius) * charge) * pulse;
    
    ctx.save();
    
    // Outer glow (large, soft)
    const outerGlow = ctx.createRadialGradient(x, y, 0, x, y, radius * 3);
    outerGlow.addColorStop(0, `rgba(0, 151, 167, ${0.3 * charge})`);
    outerGlow.addColorStop(0.5, `rgba(0, 151, 167, ${0.1 * charge})`);
    outerGlow.addColorStop(1, "transparent");
    
    ctx.beginPath();
    ctx.arc(x, y, radius * 3, 0, Math.PI * 2);
    ctx.fillStyle = outerGlow;
    ctx.fill();
    
    // Middle glow
    const midGlow = ctx.createRadialGradient(x, y, 0, x, y, radius * 1.5);
    midGlow.addColorStop(0, `rgba(77, 208, 225, ${0.8 * charge})`);
    midGlow.addColorStop(0.6, `rgba(0, 151, 167, ${0.4 * charge})`);
    midGlow.addColorStop(1, "transparent");
    
    ctx.beginPath();
    ctx.arc(x, y, radius * 1.5, 0, Math.PI * 2);
    ctx.fillStyle = midGlow;
    ctx.fill();
    
    // Core (bright white-blue)
    const coreGlow = ctx.createRadialGradient(x, y, 0, x, y, radius);
    coreGlow.addColorStop(0, "#ffffff");
    coreGlow.addColorStop(0.3, CONFIG.colors.inner);
    coreGlow.addColorStop(0.7, CONFIG.colors.outer);
    coreGlow.addColorStop(1, "transparent");
    
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fillStyle = coreGlow;
    ctx.fill();
    
    // Inner bright core
    ctx.beginPath();
    ctx.arc(x, y, radius * 0.3, 0, Math.PI * 2);
    ctx.fillStyle = "#ffffff";
    ctx.shadowColor = "#4dd0e1";
    ctx.shadowBlur = 20;
    ctx.fill();
    
    ctx.restore();
}

// ============================================
// RENDERING - LIGHTNING BOLTS
// ============================================
function drawLightning(x, y, charge) {
    if (charge < 0.2) return;
    
    const numBolts = Math.floor(CONFIG.lightningBolts * charge);
    const maxLength = CONFIG.lightningLength * charge;
    
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    
    for (let i = 0; i < numBolts; i++) {
        const angle = (i / numBolts) * Math.PI * 2 + time * 0.02;
        const length = maxLength * (0.5 + Math.random() * 0.5);
        
        // Start point (from orb edge)
        const startDist = CONFIG.orbBaseRadius * 0.8;
        const startX = x + Math.cos(angle) * startDist;
        const startY = y + Math.sin(angle) * startDist;
        
        // Draw jagged lightning bolt
        ctx.beginPath();
        ctx.moveTo(startX, startY);
        
        let currentX = startX;
        let currentY = startY;
        const segments = 4 + Math.floor(Math.random() * 3);
        
        for (let j = 0; j < segments; j++) {
            const segmentLength = length / segments;
            const jitter = (Math.random() - 0.5) * 30;
            
            currentX += Math.cos(angle) * segmentLength + Math.cos(angle + Math.PI/2) * jitter;
            currentY += Math.sin(angle) * segmentLength + Math.sin(angle + Math.PI/2) * jitter;
            
            ctx.lineTo(currentX, currentY);
        }
        
        // Glow effect
        ctx.strokeStyle = CONFIG.colors.lightning;
        ctx.lineWidth = CONFIG.lightningWidth + 4;
        ctx.shadowColor = CONFIG.colors.inner;
        ctx.shadowBlur = 15;
        ctx.globalAlpha = charge * 0.3;
        ctx.stroke();
        
        // Core line
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = CONFIG.lightningWidth;
        ctx.globalAlpha = charge * 0.8;
        ctx.stroke();
        
        // Random sparks at bolt end
        if (Math.random() > 0.7) {
            ctx.beginPath();
            ctx.arc(currentX, currentY, 2 + Math.random() * 3, 0, Math.PI * 2);
            ctx.fillStyle = CONFIG.colors.spark;
            ctx.fill();
        }
    }
    
    ctx.restore();
}

// ============================================
// RENDERING - CRACKLING INNER LIGHTNING
// ============================================
function drawCracklingCore(x, y, charge) {
    if (charge < 0.3) return;
    
    const radius = CONFIG.orbBaseRadius * charge;
    const numArcs = 3 + Math.floor(charge * 5);
    
    ctx.save();
    ctx.globalAlpha = charge * 0.7;
    
    for (let i = 0; i < numArcs; i++) {
        const startAngle = Math.random() * Math.PI * 2;
        const endAngle = startAngle + (Math.random() - 0.5) * Math.PI;
        
        ctx.beginPath();
        
        // Create jagged arc inside orb
        const points = 6;
        for (let j = 0; j <= points; j++) {
            const angle = startAngle + (endAngle - startAngle) * (j / points);
            const r = radius * (0.3 + Math.random() * 0.5);
            const px = x + Math.cos(angle) * r;
            const py = y + Math.sin(angle) * r;
            
            if (j === 0) {
                ctx.moveTo(px, py);
            } else {
                ctx.lineTo(px, py);
            }
        }
        
        ctx.strokeStyle = Math.random() > 0.5 ? "#ffffff" : CONFIG.colors.lightning;
        ctx.lineWidth = 1 + Math.random();
        ctx.shadowColor = CONFIG.colors.inner;
        ctx.shadowBlur = 10;
        ctx.stroke();
    }
    
    ctx.restore();
}

// ============================================
// MAIN RENDER LOOP
// ============================================
function render() {
    time++;
    
    // Process hand landmarks if video time changed
    if (video.currentTime !== lastVideoTime && handLandmarker) {
        lastVideoTime = video.currentTime;
        
        const results = handLandmarker.detectForVideo(video, Date.now());
        processHandLandmarks(results.landmarks);
    }
    
    // Clear canvas
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    
    // Draw mirrored video
    ctx.save();
    ctx.scale(-1, 1);
    ctx.drawImage(video, -canvas.width, 0, canvas.width, canvas.height);
    ctx.restore();
    
    // Slight darkening overlay for better effect visibility
    ctx.fillStyle = "rgba(0, 0, 0, 0.1)";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    
    // Update and draw particles
    particles = particles.filter(p => {
        const alive = p.update();
        if (alive) p.draw(ctx);
        return alive;
    });
    
    // Draw energy effects if palm is detected and open
    if (palmCenter && isPalmOpen && chargeLevel > 0.1) {
        drawEnergyOrb(palmCenter.x, palmCenter.y, chargeLevel);
        drawCracklingCore(palmCenter.x, palmCenter.y, chargeLevel);
        drawLightning(palmCenter.x, palmCenter.y, chargeLevel);
        
        // Update status
        if (chargeLevel > 0.3) {
            statusEl.textContent = chargeLevel > 0.7 ? "CHARGED!" : "CHARGING...";
            statusEl.className = "visible charging";
        }
    } else if (statusEl.classList.contains("charging")) {
        statusEl.className = "";
    }
    
    animationId = requestAnimationFrame(render);
}

// ============================================
// INITIALIZATION
// ============================================
async function init() {
    console.log("Initializing G.One Energy Blast...");
    
    // Chrome blocks camera on file:// — must use a local server
    if (window.location.protocol === "file:") {
        loadingEl.querySelector("p").innerHTML = `
            Camera doesn't work with file://<br><br>
            <strong>Choose one:</strong><br><br>
            <b>1. Live Server</b> (easiest)<br>
            Install "Live Server" in Cursor/VS Code → Right‑click index.html → Open with Live Server<br><br>
            <b>2. Double‑click</b> <code>OPEN_ME.command</code> (Python) or <code>OPEN_ME_NODE.command</code> (Node) — Mac<br><br>
            <b>3. Terminal:</b><br>
            <code>npx serve .</code> or <code>python3 -m http.server 8080</code><br><br>
            Then open <a href="http://localhost:8080">localhost:8080</a> in Chrome
        `;
        return;
    }
    
    // Request camera FIRST so permission prompt appears immediately
    loadingEl.querySelector("p").textContent = "Allow camera access...";
    const camReady = await initWebcam();
    if (!camReady) return;
    
    // Then load MediaPipe hand tracking
    loadingEl.querySelector("p").textContent = "Loading hand tracking...";
    const mpReady = await initMediaPipe();
    if (!mpReady) {
        loadingEl.querySelector("p").textContent = "Failed to load hand tracking. Please refresh.";
        return;
    }
    
    // Hide loading overlay
    loadingEl.classList.add("hidden");
    
    // Start render loop
    render();
    
    console.log("G.One Energy Blast ready! Open your palm toward the camera.");
}

// Start the app
init();
