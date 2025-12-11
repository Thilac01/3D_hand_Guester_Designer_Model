import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { FilesetResolver, HandLandmarker } from 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.0/+esm';

// --- Globals ---
let scene, camera, renderer, controls;
let handLandmarker, video;
let lastVideoTime = -1;
let results = undefined;
let mainModel = null; // Current active object (selected) or scene root

// State Machine
const MODE_VIEW = 'VIEW';
const MODE_SKETCH_RECT = 'SKETCH_RECT';
const MODE_SKETCH_CIRCLE = 'SKETCH_CIRCLE';
const MODE_EXTRUDE = 'EXTRUDE';
let currentMode = MODE_VIEW;

// Sketching Variables
let sketchPlane = null; // Invisible plane for raycasting
let sketchStartPoint = null;
let currentSketchShape = null; // Visual line loop
let activeSketch = null; // The final 2D shape object
let extrudeTarget = null; // The shape/mesh being extruded
let isInteracting = false;

// Interaction
let raycaster = new THREE.Raycaster();
let mouse = new THREE.Vector2();

// Gestures
let isGripped = false;
let isPinched = false;
let initialHandRotation = new THREE.Quaternion();
let initialModelRotation = new THREE.Quaternion();
let initialHandPosition = new THREE.Vector3();
// Zoom
let isZooming = false;
let initialZoomDist = 0;
let initialScale = new THREE.Vector3();

// UI Elements
const statusTracking = document.getElementById('status-tracking');
const statusGesture = document.getElementById('status-gesture');
const indicator = document.getElementById('action-indicator');
const indicatorText = document.getElementById('indicator-text');
const indicatorIcon = document.getElementById('indicator-icon');

init();

async function init() {
    initThreeJS();
    initUI(); // Handlers for Toolbar
    await initHandTracking();
    animate();
}

function initThreeJS() {
    const canvas = document.getElementById('canvas-container');
    scene = new THREE.Scene();

    camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 1000);
    camera.position.set(0, 3, 5);
    camera.lookAt(0, 0, 0);

    renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    renderer.setSize(window.innerWidth, window.innerHeight);
    canvas.appendChild(renderer.domElement);

    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;

    // Lighting
    scene.add(new THREE.AmbientLight(0x404040, 2));
    const dl = new THREE.DirectionalLight(0xffffff, 2);
    dl.position.set(5, 10, 5);
    scene.add(dl);

    // Sketch Plane (XZ Grid)
    const grid = new THREE.GridHelper(10, 10);
    scene.add(grid);

    // Invisible Plane for Raycasting
    const planeGeo = new THREE.PlaneGeometry(100, 100);
    const planeMat = new THREE.MeshBasicMaterial({ visible: false });
    sketchPlane = new THREE.Mesh(planeGeo, planeMat);
    sketchPlane.rotation.x = -Math.PI / 2;
    scene.add(sketchPlane);

    window.addEventListener('resize', () => {
        camera.aspect = window.innerWidth / window.innerHeight;
        camera.updateProjectionMatrix();
        renderer.setSize(window.innerWidth, window.innerHeight);
    });
}

function initUI() {
    document.getElementById('btn-rect').onclick = () => setMode(MODE_SKETCH_RECT);
    document.getElementById('btn-circle').onclick = () => setMode(MODE_SKETCH_CIRCLE);
    document.getElementById('btn-extrude').onclick = () => setMode(MODE_EXTRUDE);

    // Dimensions Modal Handlers
    document.getElementById('btn-confirm-dim').onclick = applyDimensions;
    document.getElementById('btn-cancel-dim').onclick = cancelOperation;

    // Camera Select
    const camSelect = document.getElementById('camera-select');
    if (camSelect) camSelect.onchange = (e) => initHandTracking(e.target.value);
}

function setMode(mode) {
    currentMode = mode;
    document.getElementById('current-mode').innerText = mode;

    // Reset visual cues
    document.querySelectorAll('.tool-btn').forEach(b => b.classList.remove('active'));

    if (mode === MODE_SKETCH_RECT) document.getElementById('btn-rect').classList.add('active');
    if (mode === MODE_SKETCH_CIRCLE) document.getElementById('btn-circle').classList.add('active');
    if (mode === MODE_EXTRUDE) document.getElementById('btn-extrude').classList.add('active');

    // Reset interaction states
    isInteracting = false;
    sketchStartPoint = null;
    if (currentSketchShape) {
        scene.remove(currentSketchShape);
        currentSketchShape = null;
    }
}

// --- Hand / Gesture Logic ---
async function initHandTracking(deviceId = null) {
    if (video && video.srcObject) video.srcObject.getTracks().forEach(t => t.stop());

    if (!handLandmarker) {
        const vision = await FilesetResolver.forVisionTasks("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.0/wasm");
        handLandmarker = await HandLandmarker.createFromOptions(vision, {
            baseOptions: { modelAssetPath: `https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task`, delegate: "GPU" },
            runningMode: "VIDEO", numHands: 2
        });
    }

    const constraints = { video: { width: 640, height: 480, deviceId: deviceId ? { exact: deviceId } : undefined } };
    try {
        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        video = document.getElementById('webcam');
        video.srcObject = stream;
        video.onloadedmetadata = () => video.play();
        statusTracking.innerText = "Active";
        statusTracking.className = "badge success";
        populateCameras();
    } catch (e) {
        console.error(e);
        statusTracking.innerText = "Error";
    }
}

async function populateCameras() {
    const s = document.getElementById('camera-select');
    if (s.options.length > 1) return;
    const devs = await navigator.mediaDevices.enumerateDevices();
    s.innerHTML = '<option disabled>Select Camera</option>';
    devs.filter(d => d.kind === 'videoinput').forEach(d => {
        const o = document.createElement('option');
        o.value = d.deviceId;
        o.text = d.label || 'Camera';
        s.add(o);
    });
}


function animate() {
    requestAnimationFrame(animate);
    controls.update();

    if (handLandmarker && video && video.readyState >= 2) {
        if (video.currentTime !== lastVideoTime) {
            lastVideoTime = video.currentTime;
            results = handLandmarker.detectForVideo(video, Date.now());
        }
        if (results && results.landmarks) {
            processGestures(results);
            drawLandmarks(results.landmarks);
        }
    }

    renderer.render(scene, camera);
}

// --- Core Gesture Processing ---
function processGestures(results) {
    const landmarks = results.landmarks;
    if (!landmarks || landmarks.length === 0) {
        resetGestures();
        return;
    }

    // Dual Hand Zoom Check
    if (landmarks.length === 2 && currentMode === MODE_VIEW) {
        handleDualZoom(landmarks);
        return;
    }
    isZooming = false;

    // Single Hand Interaction
    const lm = landmarks[0];
    const indexTip = lm[8]; // Cursor

    // Calculate pinch (Index Tip to Thumb Tip)
    const pinchDist = Math.hypot(lm[4].x - lm[8].x, lm[4].y - lm[8].y);
    const isPinching = pinchDist < 0.05;

    // Map Index Tip to Screen Coordinates for Raycasting
    // Video is mirrored, so x = 1 - x
    const ndc = new THREE.Vector2((1.0 - indexTip.x) * 2 - 1, -(indexTip.y * 2 - 1));

    switch (currentMode) {
        case MODE_VIEW:
            handleViewMode(lm, isPinching, ndc);
            break;
        case MODE_SKETCH_RECT:
        case MODE_SKETCH_CIRCLE:
            handleSketchMode(isPinching, ndc);
            break;
        case MODE_EXTRUDE:
            handleExtrudeMode(isPinching, ndc);
            break;
    }
}

// --- MODE: VIEW ---
function handleDualZoom(landmarks) {
    const d = Math.hypot(landmarks[0][0].x - landmarks[1][0].x, landmarks[0][0].y - landmarks[1][0].y);
    if (!isZooming) {
        isZooming = true;
        initialZoomDist = d;
        if (mainModel) initialScale.copy(mainModel.scale);
        statusGesture.innerText = "Zooming";
    } else {
        if (mainModel) {
            const r = Math.max(0.1, Math.min(d / initialZoomDist, 5));
            mainModel.scale.copy(initialScale).multiplyScalar(r);
        }
    }
}

function handleViewMode(lm, isPinch, ndc) {
    // Basic View interactions
    statusGesture.innerText = "View Mode";
    if (isPinch) {
        statusGesture.className = "badge active";
    } else {
        statusGesture.className = "badge generic";
    }
}

// --- MODE: SKETCH ---
function handleSketchMode(isPinch, ndc) {
    // Raycast to Ground Plane
    raycaster.setFromCamera(ndc, camera);
    const intersects = activeSketch ? [] : raycaster.intersectObject(sketchPlane);

    if (intersects.length > 0) {
        const point = intersects[0].point;

        if (isPinch) {
            if (!isInteracting) {
                // START SKETCH
                isInteracting = true;
                sketchStartPoint = point;
                statusGesture.innerText = "Drawing...";
                toggleIndicator(true, "Drawing", "edit");
            } else {
                // DRAG (Update Preview)
                updateSketchPreview(sketchStartPoint, point);
            }
        } else {
            if (isInteracting) {
                // RELEASE (Finish Sketch)
                isInteracting = false;
                controls.enabled = true;
                finishSketch(sketchStartPoint, point);
            }
        }
    }
}

function updateSketchPreview(start, end) {
    if (currentSketchShape) scene.remove(currentSketchShape);

    const mat = new THREE.LineBasicMaterial({ color: 0x38bdf8 });

    if (currentMode === MODE_SKETCH_RECT) {
        // Draw Rect
        const w = end.x - start.x;
        const h = end.z - start.z;
        const pts = [
            new THREE.Vector3(start.x, 0, start.z),
            new THREE.Vector3(start.x + w, 0, start.z),
            new THREE.Vector3(start.x + w, 0, start.z + h),
            new THREE.Vector3(start.x, 0, start.z + h),
            new THREE.Vector3(start.x, 0, start.z)
        ];
        const geo = new THREE.BufferGeometry().setFromPoints(pts);
        currentSketchShape = new THREE.Line(geo, mat);
    } else {
        // Circle (Radius)
        const rad = Math.hypot(end.x - start.x, end.z - start.z);
        const curve = new THREE.EllipseCurve(start.x, start.z, rad, rad, 0, 2 * Math.PI, false, 0);
        const pts = curve.getPoints(50).map(p => new THREE.Vector3(p.x, 0, p.y));
        const geo = new THREE.BufferGeometry().setFromPoints(pts);
        currentSketchShape = new THREE.Line(geo, mat);
    }

    scene.add(currentSketchShape);
}

function finishSketch(start, end) {
    const modal = document.getElementById('dimension-modal');
    const container = document.getElementById('dim-inputs');
    container.innerHTML = '';

    if (currentMode === MODE_SKETCH_RECT) {
        const w = Math.abs(end.x - start.x).toFixed(2);
        const h = Math.abs(end.z - start.z).toFixed(2);
        container.innerHTML = `
            <div class="dim-row"><label>Width</label><input type="number" id="dim-w" value="${w}"></div>
            <div class="dim-row"><label>Length</label><input type="number" id="dim-h" value="${h}"></div>
        `;
        modal.dataset.type = 'rect';
        modal.dataset.cx = (start.x + end.x) / 2;
        modal.dataset.cz = (start.z + end.z) / 2;
    } else {
        const r = Math.hypot(end.x - start.x, end.z - start.z).toFixed(2);
        container.innerHTML = `
            <div class="dim-row"><label>Radius</label><input type="number" id="dim-r" value="${r}"></div>
        `;
        modal.dataset.type = 'circle';
        modal.dataset.cx = start.x;
        modal.dataset.cz = start.z;
    }

    modal.classList.remove('hidden');
    controls.enabled = false;

    // Bind verify
    document.getElementById('btn-confirm-dim').onclick = applyDimensions;
}

function applyDimensions() {
    const modal = document.getElementById('dimension-modal');
    // Ensure we are in Sketch mode or Dimensions Mode
    const type = modal.dataset.type;

    if (type === 'extrude') {
        confirmExtrude();
        return;
    }

    modal.classList.add('hidden');
    controls.enabled = true;

    const cx = parseFloat(modal.dataset.cx);
    const cz = parseFloat(modal.dataset.cz);

    let shape;

    if (type === 'rect') {
        const w = parseFloat(document.getElementById('dim-w').value);
        const h = parseFloat(document.getElementById('dim-h').value);
        shape = new THREE.Shape();
        shape.moveTo(-w / 2, -h / 2);
        shape.lineTo(w / 2, -h / 2);
        shape.lineTo(w / 2, h / 2);
        shape.lineTo(-w / 2, h / 2);
        shape.lineTo(-w / 2, -h / 2);
    } else {
        const r = parseFloat(document.getElementById('dim-r').value);
        shape = new THREE.Shape();
        shape.absarc(0, 0, r, 0, Math.PI * 2);
    }

    const geo = new THREE.ShapeGeometry(shape);
    geo.rotateX(-Math.PI / 2);
    geo.translate(cx, 0, cz);

    const mat = new THREE.MeshStandardMaterial({ color: 0x60a5fa, side: THREE.DoubleSide, transparent: true, opacity: 0.5 });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.userData.isSketch = true;
    mesh.userData.shape2D = shape;

    scene.add(mesh);
    activeSketch = mesh;

    if (currentSketchShape) {
        scene.remove(currentSketchShape);
        currentSketchShape = null;
    }

    statusGesture.innerText = "Sketch Created";
    toggleIndicator(false);
}

function cancelOperation() {
    document.getElementById('dimension-modal').classList.add('hidden');
    controls.enabled = true;
    if (currentSketchShape) {
        scene.remove(currentSketchShape);
        currentSketchShape = null;
    }
}

// --- MODE: EXTRUDE ---
function handleExtrudeMode(isPinch, ndc) {
    raycaster.setFromCamera(ndc, camera);
    const intersects = raycaster.intersectObjects(scene.children.filter(o => o.userData.isSketch));

    if (intersects.length > 0) {
        const target = intersects[0].object;

        if (isPinch) {
            if (!isInteracting) {
                isInteracting = true;
                extrudeTarget = target;
                initialHandPosition.set(ndc.x, ndc.y, 0);
                toggleIndicator(true, "Extruding", "straighten");
            }
        } else {
            if (isInteracting) {
                // Release - Confirm
                isInteracting = false;
                controls.enabled = true;
                const estDepth = (ndc.y - initialHandPosition.y) * 10; // Scaler
                openExtrudeModal(Math.max(0.1, Math.abs(estDepth)));
            }
        }
    }
}

function openExtrudeModal(initialValue = 1.0) {
    const modal = document.getElementById('dimension-modal');
    const container = document.getElementById('dim-inputs');
    container.innerHTML = `
        <div class="dim-row"><label>Depth</label><input type="number" id="dim-depth" value="${initialValue.toFixed(2)}"></div>
    `;
    modal.dataset.type = 'extrude';
    modal.classList.remove('hidden');

    document.getElementById('btn-confirm-dim').onclick = confirmExtrude;
}

function confirmExtrude() {
    const depth = parseFloat(document.getElementById('dim-depth').value);
    document.getElementById('dimension-modal').classList.add('hidden');
    controls.enabled = true;
    toggleIndicator(false);

    if (extrudeTarget && extrudeTarget.userData.shape2D) {
        const shape = extrudeTarget.userData.shape2D;
        const extrudeSettings = { depth: depth, bevelEnabled: false };
        const geo = new THREE.ExtrudeGeometry(shape, extrudeSettings);

        geo.rotateX(Math.PI / 2); // Extrude works along Z, we want Y? Actually Extrude goes +Z.
        // If we rotate geometry X -90 => geometry lies on XZ plane. Extrude Z => Extrude -Y (down) or +Y (up)?
        // ThreeJS Extrude Geometry creates shape on XY and extrudes Z. 
        // We want shape on XZ and extrude Y.
        // So: Create on XY. Extrude Z. Rotate whole mesh X -90.

        geo.rotateX(Math.PI / 2); // Rotate flat. 

        // This rotation logic is tricky. Let's simplify:
        // Create standard mesh.

        const mat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.5, roughness: 0.2 });
        const mesh = new THREE.Mesh(geo, mat);

        // Align mesh to sketch
        mesh.rotation.x = Math.PI / 2; // Flip to stand up? 
        // Actually, just placing it at sketch position.
        // Sketch is at X, 0, Z.
        // Mesh center depends on shape.

        mesh.position.copy(extrudeTarget.position);
        mesh.rotation.x = Math.PI / 2; // Rotate 90 deg.
        mesh.translateZ(-depth); // Adjust for extrusion base

        scene.remove(extrudeTarget);
        scene.add(mesh);

        mainModel = mesh;
        extrudeTarget = null;
    }
}


function resetGestures() {
    isInteracting = false;
    isPinched = false;
    controls.enabled = true;
    toggleIndicator(false);
}

function toggleIndicator(show, text = "", icon = "") {
    if (show) {
        indicator.classList.remove('hidden');
        indicatorText.innerText = text;
        indicatorIcon.innerText = icon;
    } else {
        indicator.classList.add('hidden');
    }
}

function drawLandmarks(landmarks) {
    const canvas = document.getElementById('output_canvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#38bdf8";
    landmarks.forEach(p => {
        ctx.beginPath();
        ctx.arc((1 - p.x) * canvas.width, p.y * canvas.height, 3, 0, 2 * Math.PI);
        ctx.fill();
    });
}
