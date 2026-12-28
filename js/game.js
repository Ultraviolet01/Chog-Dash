/*
 * Chog Dash game: a rider on a rocket dodging asteroids and debris in open space.
 * Rendering and gameplay only. Menus, quests and leaderboard live in js/ui.js.
 *
 * States: "menu" (background only) -> "ready" -> "playing" -> "dead" -> "ready" ...
 */
(function (root) {
  const G = root.DashConfig.game;

  // ---------- Tuning (change these to adjust the feel) ----------
  const BOUND_X = 7, BOUND_Y = 4.2;   // play area half-width and half-height
  const HIT_R = 0.6;                  // player hitbox radius (smaller than the visible rocket + rider)
  const HIT_OFFSET_Y = 0.35;          // hitbox centre, above the rocket's middle
  const STEER_SPEED = 14;             // max sideways speed (keyboard)
  const STEER_ACCEL = 70;
  const POINTER_SPEED_X = 20, POINTER_SPEED_Y = 16;   // mouse/touch: faster, so the rocket keeps up with the pointer
  const POINTER_ACCEL = 140, POINTER_GAIN = 9;
  // Touch: the rocket moves with the finger, the same amount up/down as left/right, eased in smoothly
  const TOUCH_SENS = 1.8;      // world units per finger move, relative to what the screen shows (1 = follows the finger exactly)
  const TOUCH_SMOOTH = 16;     // how quickly the rocket closes the gap to the finger (per second, frame-rate independent)
  const TOUCH_MAX = 1.25;      // top speed vs. mouse steering, so a flick isn't a teleport
  const MAX_UP = 10;                  // max up/down speed (keyboard)
  const NEAR_MISS_MARGIN = 1.3;       // extra distance that still counts as a near miss

  const SPAWN_Z = -260, DESPAWN_Z = 12;
  const START_SPACING = 30, MIN_SPACING = 11, SPACING_SHRINK = 0.003;   // obstacles close up gradually: tightest after about 6,300 m
  const CLUSTER_START = 120, TRIPLE_START = 400;
  const SAFE_MARGIN = 1.2;

  // Obstacle mix per zone (zones and their lengths are in js/config.js). Every zone keeps the safe path.
  const ZONE_RULES = {
    outer: { rock: 0.55, huge: 0.15, drift: 1.5, rockDrift: 0 },     // balanced mix
    belt: { rock: 0.92, huge: 0.24, drift: 1.0, rockDrift: 0.3 },    // nearly all asteroids, more huge ones
    drift: { rock: 0.3, huge: 0.08, drift: 4.5, rockDrift: 1.5 },    // mostly debris, drifting hard sideways
    deep: { rock: 0.6, huge: 0.2, drift: 2.0, rockDrift: 0.5 },      // shorter view distance (see js/scenery.js)
    milky: { rock: 0.5, huge: 0.22, drift: 2.5, rockDrift: 0.8 },    // finale: everything moves, more huge rocks
  };
  // A new zone's mix fades in over this distance, starting from the previous zone's mix, so crossing a
  // gate never makes the field suddenly much more crowded (the Belt used to jump from 22% to 29% of the
  // flying area blocked in one step).
  const ZONE_RAMP_M = 800;
  function zoneRulesAt(z, zones) {
    const cur = ZONE_RULES[z.zone.id] || ZONE_RULES.outer;
    if (z.number <= 1) return cur;
    const prev = ZONE_RULES[zones[(z.index - 1 + zones.length) % zones.length].id] || ZONE_RULES.outer;
    const t = Math.min(1, Math.max(0, z.intoZone / ZONE_RAMP_M));
    if (t >= 1) return cur;
    const out = {};
    for (const k in cur) out[k] = prev[k] + (cur[k] - prev[k]) * t;
    return out;
  }

  const rand = (a, b) => a + Math.random() * (b - a);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  // Sound (js/audio.js); the game still runs if it's missing
  const sfx = name => { if (root.DashAudio) root.DashAudio.play(name); };

  function init(hooks) {
    const $ = id => document.getElementById(id);
    const hud = {
      root: $("hud"), dist: $("dist"), speed: $("speed"),
      near: $("nearMiss"),
      xpFill: $("xpFill"), xpLevel: $("xpLevel"), shieldBox: $("shieldBox"), shieldCount: $("shieldCount"), newBest: $("newBest"), zoneLabel: $("zoneLabel"), zoneBanner: $("zoneBanner"), flash: $("flash"), zoneFlash: $("zoneFlash"),
      pauseBtn: $("hudPauseBtn"), pauseBox: $("pauseBox"), pauseDist: $("pauseDist"), countdown: $("countdown"),
    };

    // ---------- Renderer, scene, camera ----------
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    // Start at the screen's pixel density (max 1.5) and lower it if the frame rate drops
    let pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
    renderer.setPixelRatio(pixelRatio);
    renderer.domElement.id = "gameCanvas";
    document.body.insertBefore(renderer.domElement, document.body.firstChild);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x04050f);
    scene.fog = new THREE.Fog(0x05061a, 90, 250);
    // Far plane well past the backdrop (about 960 away): when the camera turns toward the rocket at the edges of a
    // wide screen, the backdrop's far corners get deeper than that, and a closer far plane cut them off (black corners)
    const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 3000);
    let baseCamZ = 7, camFollowX = 0.6;
    const PORTRAIT_VIEW = 3.8;   // tall screens: half-width of the view at the rocket, in world units

    function resize() {
      const w = window.innerWidth, h = window.innerHeight;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      // Wide screens: the camera stands far enough back for the whole flying area (and anything that can hit you).
      // Tall (portrait) screens: that would put the camera ~3.5x further back and make the rocket tiny, so instead it
      // shows a band about PORTRAIT_VIEW units either side and follows the rocket sideways (see camFollowX), which
      // still brings every part of the flying area into view as you steer there.
      const fit = halfW => halfW / (Math.tan(THREE.MathUtils.degToRad(35)) * camera.aspect);
      baseCamZ = camera.aspect >= 1 ? Math.max(7, fit(BOUND_X + 1.2)) : Math.max(7, fit(PORTRAIT_VIEW));
      // How much of the rocket's sideways move the camera copies: at the edge of the flying area, the view's edge
      // lines up with the area's edge (plus margin)
      camFollowX = camera.aspect >= 1 ? 0.6 : Math.max(0.6, (BOUND_X + 1.2 - PORTRAIT_VIEW) / BOUND_X);
      camera.updateProjectionMatrix();
    }
    window.addEventListener("resize", resize);
    resize();

    // Cool key light with blue and violet fills, to match the nebula
    const ambient = new THREE.AmbientLight(0x6070b0, 0.55);
    scene.add(ambient);
    const sun = new THREE.DirectionalLight(0xe6ebff, 1.0);
    sun.position.set(5, 8, 6);
    scene.add(sun);
    const rim = new THREE.DirectionalLight(0x8a5cff, 0.9);
    rim.position.set(-4, -2, -10);
    scene.add(rim);
    const fill = new THREE.DirectionalLight(0x3b7bff, 0.5);
    fill.position.set(-8, 2, 2);
    scene.add(fill);

    const dotTex = new THREE.CanvasTexture(root.DashArt.dotCanvas());

    // ---------- Background: nebula backdrop, black hole, stars, warp streaks (js/scenery.js) ----------
    const scenery = root.DashScenery.create(scene, dotTex, { ambient, rim, fill });

    // ---------- Player: rocket with a rider on top ----------
    const player = new THREE.Group();
    const rocket = new THREE.Group();
    // A little self-light in the paint colour keeps it true under the blue and violet space lights
    const hullMat = new THREE.MeshStandardMaterial({ color: 0xe9e4d8, metalness: 0.3, roughness: 0.45, emissive: 0xe9e4d8, emissiveIntensity: 0.22 });
    const trimMat = new THREE.MeshStandardMaterial({ color: 0xff7a2f, metalness: 0.3, roughness: 0.5, emissive: 0xff7a2f, emissiveIntensity: 0.15 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x2b3340, metalness: 0.6, roughness: 0.4 });

    const hull = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.42, 2.2, 20), hullMat);
    hull.rotation.x = Math.PI / 2;                  // lies along z, nose toward -z
    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.36, 0.8, 20), trimMat);
    nose.rotation.x = -Math.PI / 2;
    nose.position.z = -1.5;
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.43, 0.43, 0.18, 20), trimMat);
    band.rotation.x = Math.PI / 2;
    band.position.z = 0.55;
    const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.22, 0.35, 16), darkMat);
    nozzle.rotation.x = Math.PI / 2;
    nozzle.position.z = 1.25;
    rocket.add(hull, nose, band, nozzle);
    for (let k = 0; k < 3; k++) {
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.55, 0.6), trimMat);
      const a = (k / 3) * Math.PI * 2 + Math.PI;    // one fin straight down, two angled up
      fin.position.set(Math.sin(a) * 0.5, Math.cos(a) * 0.5, 0.85);
      fin.rotation.z = -a;
      rocket.add(fin);
    }
    // Cockpit: a round seat tub with a rim on top of the hull. The rider sits inside it, so the
    // tub hides the lower body in a clean curve and only the shoulders and head show above the rim.
    const tub = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.34, 0.34, 24, 1, true),
      new THREE.MeshStandardMaterial({ color: 0x2b3340, metalness: 0.6, roughness: 0.4, side: THREE.DoubleSide }));
    tub.position.set(0, 0.28, 0.15);
    const tubRim = new THREE.Mesh(new THREE.TorusGeometry(0.4, 0.055, 10, 28), trimMat);
    tubRim.rotation.x = Math.PI / 2;
    tubRim.position.set(0, 0.45, 0.15);
    rocket.add(tub, tubRim);

    const flameMat = new THREE.MeshBasicMaterial({ color: 0xffb84d, transparent: true, opacity: 0.85 });
    const flame = new THREE.Mesh(new THREE.ConeGeometry(0.2, 0.7, 14), flameMat);
    flame.rotation.x = Math.PI / 2;                 // tip points back toward the camera
    rocket.add(flame);

    // Rider sprite always faces the camera, so the rider stays readable
    const riderMat = new THREE.SpriteMaterial({ map: null, transparent: true });
    const riderTex = { side: new THREE.CanvasTexture(root.DashArt.rookieThreeQuarterCanvas()), back: new THREE.CanvasTexture(root.DashArt.rookieBackCanvas()) };
    const rider = new THREE.Sprite(riderMat);
    rider.scale.set(1.7, 1.7, 1);
    rider.position.set(0, 1.12, 0.15);
    player.add(rocket, rider);
    scene.add(player);
    useRiderPose("side");

    // Rider views: side (home screen: three-quarter back view, rocket angled up-left) and back (flying away from the
    // camera, looking where the rocket goes)
    function useRiderPose(name) {
      const t = riderTex[name];
      if (riderMat.map !== t) { riderMat.map = t; riderMat.needsUpdate = true; }
    }

    // ---------- Exhaust particles (one pooled point cloud, drawn in a single call) ----------
    const EXHAUST = 60, EXHAUST_RGB = [1, 0.72, 0.3];
    const exPos = new Float32Array(EXHAUST * 3), exCol = new Float32Array(EXHAUST * 3);
    const exVel = new Float32Array(EXHAUST * 3), exLife = new Float32Array(EXHAUST), exMax = new Float32Array(EXHAUST);
    const exGeo = new THREE.BufferGeometry();
    exGeo.setAttribute("position", new THREE.BufferAttribute(exPos, 3));
    exGeo.setAttribute("color", new THREE.BufferAttribute(exCol, 3));
    const exPoints = new THREE.Points(exGeo, new THREE.PointsMaterial({ size: 0.35, map: dotTex, vertexColors: true,
      transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    exPoints.frustumCulled = false;
    scene.add(exPoints);
    const nozzleWorld = new THREE.Vector3();
    let exhaustIdx = 0, emitAcc = 0;
    function emitExhaust(thrusting) {
      const i = exhaustIdx;
      exhaustIdx = (exhaustIdx + 1) % EXHAUST;
      nozzleWorld.set(0, 0, 1.45).applyMatrix4(rocket.matrixWorld);
      exPos[i * 3] = nozzleWorld.x; exPos[i * 3 + 1] = nozzleWorld.y; exPos[i * 3 + 2] = nozzleWorld.z;
      exVel[i * 3] = rand(-0.6, 0.6); exVel[i * 3 + 1] = rand(-0.6, 0.6) - (thrusting ? 1.2 : 0); exVel[i * 3 + 2] = rand(9, 13);
      exMax[i] = exLife[i] = rand(0.18, 0.28);
    }
    function updateExhaust(dt) {
      for (let i = 0; i < EXHAUST; i++) {
        if (exLife[i] <= 0) { exCol[i * 3] = exCol[i * 3 + 1] = exCol[i * 3 + 2] = 0; continue; }
        exLife[i] -= dt;
        exPos[i * 3] += exVel[i * 3] * dt; exPos[i * 3 + 1] += exVel[i * 3 + 1] * dt; exPos[i * 3 + 2] += exVel[i * 3 + 2] * dt;
        const k = Math.max(0, exLife[i] / exMax[i]) * 0.6;   // additive blending: darker = more transparent
        exCol[i * 3] = EXHAUST_RGB[0] * k; exCol[i * 3 + 1] = EXHAUST_RGB[1] * k; exCol[i * 3 + 2] = EXHAUST_RGB[2] * k;
      }
      exGeo.attributes.position.needsUpdate = true;
      exGeo.attributes.color.needsUpdate = true;
    }

    // ---------- Home screen hero on tall (phone) screens ----------
    // The UI tells us where on screen there is free space for the rocket (between PLAY and the bottom
    // buttons); this finds the height that puts the rocket and rider there.
    let heroScreenY = null;   // 0 = top of the screen, 1 = bottom
    const heroRay = new THREE.Vector3();
    function tallHeroY() {
      if (heroScreenY == null) return -2.3;
      heroRay.set(0, 1 - heroScreenY * 2, 0.5).unproject(camera).sub(camera.position).normalize();
      if (Math.abs(heroRay.z) < 1e-4) return -2.3;
      const t = -camera.position.z / heroRay.z;
      return clamp(camera.position.y + heroRay.y * t - 0.6, -6, 2);   // 0.6: centre of rocket + rider
    }

    // ---------- Obstacle shapes ----------
    function makeRockGeo() {
      const g = new THREE.IcosahedronGeometry(1, 1);
      const pos = g.attributes.position, bump = {};
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const key = x.toFixed(3) + "," + y.toFixed(3) + "," + z.toFixed(3);   // shared corners move together
        if (!(key in bump)) bump[key] = 0.8 + Math.random() * 0.4;
        const s = bump[key];
        pos.setXYZ(i, x * s, y * s * 0.85, z * s);
      }
      g.computeVertexNormals();
      return g;
    }
    const rockGeos = [makeRockGeo(), makeRockGeo(), makeRockGeo(), makeRockGeo()];
    const rockMat = new THREE.MeshStandardMaterial({ color: 0x7f7b8c, roughness: 0.95, flatShading: true });
    const debris = {
      plate: { geo: new THREE.BoxGeometry(1.6, 1.6, 0.2), mat: new THREE.MeshStandardMaterial({ color: 0x7d8a99, metalness: 0.6, roughness: 0.4 }), r: 0.9 },
      tube: { geo: new THREE.CylinderGeometry(0.35, 0.35, 2.4, 12), mat: new THREE.MeshStandardMaterial({ color: 0xb07040, metalness: 0.4, roughness: 0.5 }), r: 1.0 },
      shard: { geo: new THREE.TetrahedronGeometry(0.9), mat: new THREE.MeshStandardMaterial({ color: 0x9fb3c8, metalness: 0.3, roughness: 0.5, flatShading: true }), r: 0.7 },
    };
    const debrisKinds = Object.keys(debris);
    const bitGeo = new THREE.TetrahedronGeometry(0.12);

    // ---------- Pickups (js/pickups.js), Radar outlines, Dash ram glow ----------
    const radarMat = new THREE.MeshBasicMaterial({ color: 0x4fe0c5, wireframe: true, transparent: true, opacity: 0.6,
      fog: false, depthWrite: false });
    const ramGlow = new THREE.Mesh(new THREE.SphereGeometry(0.75, 16, 12), new THREE.MeshBasicMaterial({ color: 0xffb84d,
      transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false }));
    ramGlow.position.set(0, 0.1, -1.7);
    ramGlow.scale.set(1, 1, 1.6);
    ramGlow.visible = false;
    player.add(ramGlow);
    let flashTimer = 0;
    const sparkMats = {};
    const pickups = root.DashPickups.create(scene, {
      player: () => player.position, hitOffsetY: HIT_OFFSET_Y, boundX: BOUND_X, boundY: BOUND_Y,
      // The rocket and rider's shape (relative to the player), so pickups are collected wherever they touch:
      // the hull from nose tip to nozzle, and the rider sprite above the cockpit
      body: { front: -1.9, back: 1.4, hullR: 0.45, riderZ: 0.15, riderHalfW: 0.65, riderBottom: 0.3, riderTop: 1.95 },
      spawnZ: () => spawnZ(), despawnZ: DESPAWN_Z,
      sparkle: (pos, color) => {
        if (!sparkMats[color]) sparkMats[color] = new THREE.MeshBasicMaterial({ color });
        burst(pos, [sparkMats[color]], 6, 3);
      },
      nova: clearAhead,
      runTime: () => runTime,
    });
    // Clears every small obstacle in view; huge asteroids stay
    function clearAhead() {
      obstacles.forEach(o => { if (!o.huge && o.mesh.position.z > -230) smash(o); });
      flashTimer = 0.5;
      shake = Math.max(shake, 0.2);
    }

    // Destroy an obstacle with a burst of pieces (Dash, Nova, revive)
    let lastSmashSound = 0;
    function smash(o) {
      // One crunch per burst (Nova can smash many at once)
      if (performance.now() - lastSmashSound > 70) { lastSmashSound = performance.now(); sfx("smash"); }
      if (o.gone) return;
      o.gone = true;
      burst(o.mesh.position, [o.mesh.material], 10, 6);
      scene.remove(o.mesh);
    }

    // ---------- Input ----------
    const keys = {};
    let steerMode = "keys";
    const pointerTarget = { x: 0, y: 0 };
    // After a boost pick the mouse is wherever the card was. The rocket must not fly there: it stays put and the mouse
    // steers it with an offset, which fades out as the mouse moves until rocket and mouse line up again.
    const mouseOff = { x: 0, y: 0 }, lastMouse = { x: -1, y: -1 };
    let lastTouch = null, engineTimer = 0;

    window.addEventListener("keydown", e => {
      if (state === "menu" || e.target.tagName === "INPUT" || document.querySelector(".panel.show")) return;
      keys[e.code] = true;
      if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "KeyA", "KeyD", "KeyW", "KeyS"].includes(e.code)) steerMode = "keys";
      if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) e.preventDefault();
      if (picking) return;
      if ((e.code === "KeyP" || e.code === "Escape") && !e.repeat) { if (paused && !counting) resume(); else pause(); return; }
      if ((e.code === "Space" || e.code === "Enter") && !e.repeat) onPress();
    });
    window.addEventListener("keyup", e => { keys[e.code] = false; });
    // Leaving the game (another window, another tab, the phone's home screen) pauses the run
    window.addEventListener("blur", () => { for (const k in keys) keys[k] = false; pause(); });
    document.addEventListener("visibilitychange", () => { if (document.hidden) pause(); });

    // Touch: a finger drags the rocket
    const fingers = new Set();
    renderer.domElement.addEventListener("pointerdown", e => {
      if (state === "menu") return;
      if (e.pointerType !== "mouse") {
        fingers.add(e.pointerId);
        if (fingers.size >= 2) return;   // a second finger on the screen doesn't take over the steering
        lastTouch = { x: e.clientX, y: e.clientY };
        // A new swipe starts from where the rocket is now (no jump to an old target)
        pointerTarget.x = player.position.x; pointerTarget.y = player.position.y;
      }
      onPress();
    });
    // iOS Safari: no pinch or double-tap zoom while playing
    ["gesturestart", "dblclick"].forEach(ev => document.addEventListener(ev, e => { if (state !== "menu") e.preventDefault(); }, { passive: false }));
    window.addEventListener("pointermove", e => {
      // The rocket follows the mouse: left/right and up/down
      if (e.pointerType === "mouse") {
        const fade = lastMouse.x < 0 ? 1 : Math.exp(-Math.hypot(e.clientX - lastMouse.x, e.clientY - lastMouse.y) / 700);
        lastMouse.x = e.clientX; lastMouse.y = e.clientY;
        if (picking) return;   // moving to the cards doesn't steer
        steerMode = "pointer";
        mouseOff.x *= fade; mouseOff.y *= fade;
        const at = mouseWorld();
        pointerTarget.x = clamp(at.x + mouseOff.x, -BOUND_X, BOUND_X);
        pointerTarget.y = clamp(at.y + mouseOff.y, -BOUND_Y, BOUND_Y);
      } else if (lastTouch) {
        // Touch steers by dragging (in any direction), so the finger doesn't cover the rider. The same world distance
        // per pixel both ways (from what the camera shows at the rocket), so up/down feels like left/right.
        steerMode = "touch";
        const u = touchUnitsPerPx();
        pointerTarget.x = clamp(pointerTarget.x + (e.clientX - lastTouch.x) * u, -BOUND_X, BOUND_X);
        pointerTarget.y = clamp(pointerTarget.y - (e.clientY - lastTouch.y) * u, -BOUND_Y, BOUND_Y);
        lastTouch = { x: e.clientX, y: e.clientY };
      }
    });
    // Where the mouse points in the play area
    const mouseWorld = () => ({ x: (lastMouse.x / window.innerWidth * 2 - 1) * BOUND_X, y: -(lastMouse.y / window.innerHeight * 2 - 1) * BOUND_Y });
    // World units per screen pixel at the rocket's depth (base field of view, so speed-ups don't change the feel)
    function touchUnitsPerPx() {
      const d = Math.max(4, camera.position.z - player.position.z);
      return 2 * Math.tan(THREE.MathUtils.degToRad(35)) * d / window.innerHeight * TOUCH_SENS;
    }
    const release = e => { fingers.delete(e.pointerId); if (!fingers.size) lastTouch = null; };
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);

    // ---------- Run state ----------
    let state = "menu", deadAt = 0, runStartedAt = 0;
    let distance = 0, sinceSpawn = 0, nextSpacing = START_SPACING;
    let obstacles = [], bits = [];
    const vel = { x: 0, y: 0 };
    const safe = { x: 0, y: 0 };
    let shake = 0, idleY = 0, runTime = 0, newBestShown = false;
    let nearMisses = 0, nearTimer = 0;
    // Pause: the world freezes; Resume counts down 3, 2, 1 before the run goes on. Paused time doesn't count as run time.
    let paused = false, counting = false, pausedAt = 0, countTimer = null;
    // New high score: the rocket is drawn on its own into the celebration screen (see celebrate)
    let celebrating = false;
    let setup = { bestToBeat: 0 };
    // Boost cards (js/cards.js): picks so far, whether the pick screen is open, and this run's cards and their effects
    let picks = 0, picking = false, shields = 0, cardsTaken = {}, cardMod = {};

    const meters = () => Math.floor(distance / G.unitsPerMeter);
    const baseSpeed = () => root.DashRules.speedAt(meters());
    // Past the early ramp the world keeps speeding up. To stay fair: obstacles spawn further ahead
    // (about 2.4 s of warning), groups never get closer in time than at rampSpeed, and steering scales up.
    const speedScale = () => Math.max(1, baseSpeed() / G.rampSpeed);
    const steerScale = () => Math.min(1.8, Math.sqrt(speedScale()));
    const spawnZ = () => -Math.min(880, Math.max(260, baseSpeed() * 2.4));
    const currentSpacing = () => Math.max(START_SPACING - meters() * SPACING_SHRINK, MIN_SPACING * speedScale());

    function clearField() {
      gates.forEach(g => scene.remove(g));
      gates = []; gateFor = -1; zoneFlashTimer = 0; hud.zoneFlash.style.opacity = 0;
      obstacles.forEach(o => scene.remove(o.mesh));
      bits.forEach(b => scene.remove(b.mesh));
      obstacles = []; bits = [];
    }

    function toReady() {
      resetCards();
      if (paused || counting) finishPause();
      stopCelebrate();
      clearField();
      distance = 0; sinceSpawn = 0; nextSpacing = START_SPACING;
      vel.x = vel.y = 0; safe.x = safe.y = 0; pointerTarget.x = pointerTarget.y = 0;
      nearMisses = 0;
      runTime = 0;
      newBestShown = false;
      hud.newBest.classList.remove("show");
      pickups.reset();
      zoneKey = null; bannerTimer = 0;
      hud.zoneBanner.style.opacity = 0;
      scenery.setZone("outer", true);
      player.position.z = 0;
      player.visible = true;
      state = "ready";
      updateHud(0);
      hud.root.style.display = "block";
      if (hooks.onReady) hooks.onReady();
    }

    function toMenu() {
      resetCards();
      if (paused || counting) finishPause();
      stopCelebrate();
      if (root.DashAudio) { root.DashAudio.setEngine(false, 0, false); root.DashAudio.setZone(0); }
      clearField();
      pickups.reset();
      state = "menu";
      player.position.z = 0;
      player.visible = true;
      hud.root.style.display = "none";
    }

    function start() {
      sfx("launch");
      state = "playing";
      runStartedAt = performance.now();
      runTime = 0;
      scenery.warp();
      for (let z = -90; z > SPAWN_Z; z -= START_SPACING) spawnGroup(z);
      if (hooks.onStart) hooks.onStart();
    }

    function pause() {
      if (state !== "playing" || picking) return;
      if (counting) { clearTimeout(countTimer); counting = false; hud.countdown.className = ""; }   // paused again mid-countdown
      else if (paused) return;
      else pausedAt = performance.now();
      paused = true;
      for (const k in keys) keys[k] = false;
      if (root.DashAudio) root.DashAudio.setEngine(false, 0, false);
      hud.pauseDist.textContent = meters().toLocaleString() + " m";
      hud.pauseBox.classList.add("show");
      document.body.classList.add("paused");
      if (hooks.onPause) hooks.onPause(true);
    }
    // Resume: 3, 2, 1, then the world moves again
    function resume() {
      if (!paused || counting) return;
      counting = true;
      hud.pauseBox.classList.remove("show");
      const tick = n => {
        if (n === 0) { finishPause(); return; }
        hud.countdown.textContent = n;
        hud.countdown.className = ""; void hud.countdown.offsetWidth; hud.countdown.className = "show";
        sfx("click");
        countTimer = setTimeout(() => tick(n - 1), 1000);
      };
      tick(3);
    }
    function finishPause() {
      clearTimeout(countTimer);
      if (paused) runStartedAt += performance.now() - pausedAt;   // paused time isn't run time
      paused = counting = false;
      hud.countdown.className = "";
      hud.pauseBox.classList.remove("show");
      document.body.classList.remove("paused");
      clock.getDelta();                                           // no jump in the first frame back
      if (hooks.onPause) hooks.onPause(false);
    }
    // ---------- Boost cards ----------
    // XP earns the next pick: 1 per metre, 10 per near miss, 2 per Stardust
    const xp = () => meters() + nearMisses * 10 + pickups.stats().stardust * 2;
    function resetCards() {
      root.DashCards.close();
      picks = 0; picking = false; shields = 0; cardsTaken = {}; cardMod = { nearMargin: 0, steer: 1 };
      mouseOff.x = mouseOff.y = 0;
      updateCardHud();
    }
    function updateCardHud() {
      const from = picks ? root.DashCards.nextAt(picks - 1) : 0, need = root.DashCards.nextAt(picks) - from;
      const w = Math.round(clamp((xp() - from) / need, 0, 1) * 100) + "%";
      if (hud.xpFill._w !== w) { hud.xpFill._w = w; hud.xpFill.style.width = w; }
      setText(hud.xpLevel, "BOOST " + (picks + 1));
      hud.shieldBox.classList.toggle("on", shields > 0);
      setText(hud.shieldCount, "\u00d7" + shields);
    }
    // The world stops, like a pause, while the player picks 1 of 3 cards. Then it goes on at once, with everything ahead
    // cleared so the pick never costs a life.
    function openPick() {
      picking = paused = true;
      pausedAt = performance.now();
      for (const k in keys) keys[k] = false;
      if (root.DashAudio) root.DashAudio.setEngine(false, 0, false);
      sfx("badge");
      const after = [];
      const ctx = { pickups, taken: cardsTaken, addShield(n) { shields += n; }, setMod(k, v) { cardMod[k] = v; }, getMod: k => cardMod[k], later(f) { after.push(f); } };
      root.DashCards.offer(ctx, card => {
        picks++;
        if (card) card.apply(ctx);
        picking = false;
        if (lastMouse.x >= 0) { const at = mouseWorld(); mouseOff.x = player.position.x - at.x; mouseOff.y = player.position.y - at.y; }
        pointerTarget.x = player.position.x; pointerTarget.y = player.position.y;
        updateCardHud();
        finishPause();
        after.forEach(f => f());
        clearAhead();
        sfx("nova");
      });
    }

    // End run (from the pause screen): the run ends here, the same as a crash
    function endRun() {
      if (state !== "playing") return;
      finishPause();
      die();
    }
    hud.pauseBtn.addEventListener("click", e => { e.stopPropagation(); if (paused && !counting) resume(); else pause(); });
    $("pauseResume").addEventListener("click", e => { e.stopPropagation(); resume(); });
    $("pauseEnd").addEventListener("click", e => { e.stopPropagation(); endRun(); });

    function onPress() {
      if (picking) return;
      if (paused) { if (!counting) resume(); return; }
      if (state === "ready") start();
      // Retry (Space, Enter, click or tap after a crash): the UI restarts straight away if it can
      else if (state === "dead" && performance.now() > deadAt + 600) { if (hooks.onRetry) hooks.onRetry(); else toReady(); }
    }

    function burst(pos, mats, count, spread) {
      for (let i = 0; i < count; i++) {
        const mesh = new THREE.Mesh(bitGeo, mats[i % mats.length]);
        mesh.position.copy(pos);
        scene.add(mesh);
        bits.push({ mesh, v: new THREE.Vector3(rand(-spread, spread), rand(-spread, spread), rand(-spread, spread)), life: 0.9 });
      }
    }

    function die() {
      state = "dead";
      document.body.classList.remove("dashing", "slowmo");
      bannerTimer = 0;
      hud.zoneBanner.style.opacity = 0;
      deadAt = performance.now();
      sfx("crash");
      if (root.DashAudio) root.DashAudio.setEngine(false, 0, false);
      shake = 0.35;
      player.visible = false;
      burst(player.position, [hullMat, trimMat], 28, 6);
      const m = meters();
      if (hooks.onEnd) hooks.onEnd({
        meters: m,
        durationMs: Math.round(deadAt - runStartedAt),
        nearMisses,
        stardust: pickups.stats().stardust,
        powerups: pickups.stats().powerups, horns: pickups.stats().horns, livesUsed: pickups.stats().livesUsed,
        bankLivesUsed: pickups.stats().bankUsed,
      });
    }

    // ---------- New high score: the rocket and its rider fly off into the light on the celebration screen ----------
    // The player is moved into a small scene of its own and drawn into the screen's own canvas (transparent, so the
    // page's background shows behind it), then put back when the screen closes. Seen from behind, as in flight: it rises
    // in from the bottom, holds for a moment, then flies away north into the distance until it's gone.
    // opts: { onVanishPoint(xPercent, yPercent): where it disappears (for the light burst), onFlyAway(), onGone() }
    let hs = null, hsLoop = 0;
    const HS_START = new THREE.Vector3(), HS_END = new THREE.Vector3(0, 7, -95);
    function celebrate(canvas, opts) {
      stopCelebrate();
      const o = opts || {};
      if (!hs || hs.canvas !== canvas) {
        const r = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
        r.setClearColor(0x000000, 0);
        const s = new THREE.Scene();
        s.add(new THREE.HemisphereLight(0xeef8ff, 0x2a4590, 0.95));
        const key = new THREE.DirectionalLight(0xffffff, 1.0); key.position.set(3, 6, 8); s.add(key);
        const glow = new THREE.DirectionalLight(0x7fd8ff, 0.7); glow.position.set(-2, 4, -6); s.add(glow);   // the blue light ahead
        hs = { canvas, r, s, cam: new THREE.PerspectiveCamera(30, 1, 0.1, 200) };
      }
      celebrating = true;
      hs.w = hs.h = 0;
      hs.s.add(player);   // (leaves the game scene while shown)
      player.visible = true;
      const t0 = performance.now();
      let gone = false, flying = false;
      const loop = () => {
        hsLoop = requestAnimationFrame(loop);
        const w = canvas.clientWidth, h = canvas.clientHeight;
        if (!w || !h) return;
        if (hs.w !== w || hs.h !== h) {
          hs.w = w; hs.h = h;
          hs.r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
          hs.r.setSize(w, h, false);
          hs.cam.aspect = w / h;
          hs.cam.position.set(0, 0.6, w / h < 1 ? 15 : 10);   // tall screens: step back so the rocket fits the width
          // Where it hovers: low in the middle, clear of the score at the top and "Tap to continue" at the bottom
          if (w / h < 1) HS_START.set(0, -0.9, 2.5); else HS_START.set(0, -0.35, 1.5);
          hs.cam.lookAt(0, 1.4, -20);
          hs.cam.updateProjectionMatrix();
          hs.cam.updateMatrixWorld();
          const v = HS_END.clone().project(hs.cam);   // the light sits where the rocket disappears
          if (o.onVanishPoint) o.onVanishPoint((v.x + 1) * 50, (1 - v.y) * 50);
        }
        const t = (performance.now() - t0) / 1000;
        const rise = Math.min(1, t / 0.7), up = 1 - Math.pow(1 - rise, 3);     // 0 - 0.7 s: rise in from the bottom
        const fly = Math.max(0, Math.min(1, (t - 1.4) / 3.2)), away = Math.pow(fly, 2.2);   // 1.4 - 4.6 s: away into the light
        const bob = Math.sin(t * 5) * 0.12 * (1 - fly);
        player.position.set(
          Math.sin(t * 1.6) * 0.25 * (1 - fly),
          (1 - up) * -7 + HS_START.y + (HS_END.y - HS_START.y) * away + bob,
          HS_START.z + (HS_END.z - HS_START.z) * away);
        // From behind, nose ahead; tilted up while it climbs away, with a little banking as it sways
        player.rotation.set(0.08 + 0.14 * Math.min(1, fly * 3), 0, Math.cos(t * 1.6) * 0.1 * (1 - fly));
        if (fly > 0 && !flying) { flying = true; if (o.onFlyAway) o.onFlyAway(); }
        if (fly >= 1 && !gone) { gone = true; player.visible = false; if (o.onGone) o.onGone(); }
        hs.r.render(hs.s, hs.cam);
      };
      loop();
    }
    function stopCelebrate() {
      if (!celebrating) return;
      cancelAnimationFrame(hsLoop);
      celebrating = false;
      scene.add(player);
      player.position.set(0, 0, 0); player.rotation.set(0, 0, 0);
      player.visible = state !== "dead";
    }

    // ---------- Obstacles ----------
    function makeObstacle(rules) {
      rules = rules || ZONE_RULES.outer;
      let mesh, hitR, vx = 0, vy = 0, huge = false;
      if (Math.random() < rules.rock) {
        huge = Math.random() < rules.huge;
        const s = huge ? rand(2.2, 2.8) : rand(0.9, 1.7);
        mesh = new THREE.Mesh(rockGeos[Math.floor(Math.random() * rockGeos.length)], rockMat);
        mesh.scale.setScalar(s);
        hitR = s * 0.9;
        if (rules.rockDrift && !huge) { vx = rand(-rules.rockDrift, rules.rockDrift); vy = rand(-rules.rockDrift, rules.rockDrift); }
      } else {
        const d = debris[debrisKinds[Math.floor(Math.random() * debrisKinds.length)]];
        const s = rand(0.9, 1.4);
        mesh = new THREE.Mesh(d.geo, d.mat);
        mesh.scale.setScalar(s);
        hitR = d.r * s;
        vx = rand(-rules.drift, rules.drift); vy = rand(-rules.drift, rules.drift);   // debris drifts
      }
      mesh.rotation.set(rand(0, 6.3), rand(0, 6.3), rand(0, 6.3));
      const spin = new THREE.Vector3(rand(-1, 1), rand(-1, 1), rand(-1, 1)).multiplyScalar(vx ? 2 : 0.5);
      return { mesh, hitR, vx, vy, spin, huge, passed: false };
    }

    function spawnGroup(z) {
      const speed = baseSpeed();
      const spacing = nextSpacing;
      // Move the guaranteed-safe point no further than the rocket can travel before the group arrives
      const reach = (spacing / speed) * Math.min(STEER_SPEED, MAX_UP) * steerScale() * 0.7 + 1;
      safe.x = clamp(safe.x + rand(-reach, reach), -BOUND_X + 0.8, BOUND_X - 0.8);
      safe.y = clamp(safe.y + rand(-reach, reach), -BOUND_Y + 0.8, BOUND_Y - 0.8);

      const m = meters();
      let count = 1;
      if (m > CLUSTER_START && Math.random() < Math.min(0.6, (m - CLUSTER_START) / 500)) count = 2;
      if (m > TRIPLE_START && Math.random() < Math.min(0.4, (m - TRIPLE_START) / 800)) count = 3;

      const arrive = -z / speed;
      // Breather around zone boundaries: nothing to dodge while flying through a warp gate
      if (nearBoundary(m + Math.floor(-z / G.unitsPerMeter))) { nextSpacing = currentSpacing(); return; }
      // Use the zone the group will be in when it reaches the rocket
      const rules = zoneRulesAt(root.DashRules.zoneAt(m + Math.floor(-z / G.unitsPerMeter)), G.zones);
      for (let n = 0; n < count; n++) {
        const o = makeObstacle(rules);
        for (let t = 0; t < 8; t++) {
          let x, y;
          if (n === 0 && Math.random() < 0.35) { x = player.position.x + rand(-1, 1); y = player.position.y + HIT_OFFSET_Y + rand(-1, 1); }
          else { x = rand(-BOUND_X - 1, BOUND_X + 1); y = rand(-BOUND_Y - 1, BOUND_Y + 1); }
          const dx = x - safe.x, dy = y - (safe.y + HIT_OFFSET_Y), need = o.hitR + HIT_R + SAFE_MARGIN;
          if (dx * dx + dy * dy < need * need) continue;
          // (x, y) is where it will be on arrival; start it back along its drift
          o.mesh.position.set(x - o.vx * arrive, y - o.vy * arrive, z + rand(-3, 3));
          scene.add(o.mesh);
          obstacles.push(o);
          break;
        }
      }
      nextSpacing = currentSpacing() * rand(0.85, 1.2) * (count > 1 ? 1.3 : 1);
    }

    // ---------- Zones ----------
    let zoneKey = null, bannerTimer = 0;
    function zoneText(z) { return z.zone.name + (z.loop > 1 ? " · Loop " + z.loop : ""); }
    // Zone transitions: a warp gate appears ahead of each boundary; crossing it fires a warp burst,
    // a flash in the new zone's colour, a quick scenery switch and the ENTERING banner.
    const GATE_LEAD_M = 125;          // the gate appears this far before the boundary
    const BREATHER_M = 45;            // no obstacles this close to a boundary, either side
    let gates = [], gateFor = -1, zoneFlashTimer = 0;

    function updateGates(dt, speed) {
      const m = meters(), z = root.DashRules.zoneAt(m);
      const remaining = z.endMeters - m;
      // Lead grows with speed so the gate always shows up a couple of seconds ahead
      if (remaining <= Math.max(GATE_LEAD_M, -spawnZ() / G.unitsPerMeter) && gateFor !== z.number) {
        gateFor = z.number;
        const next = root.DashRules.zoneAt(z.endMeters + 1);
        const gate = scenery.makeGate(next.zone.id);
        gate.position.set(0, HIT_OFFSET_Y, -remaining * G.unitsPerMeter);
        scene.add(gate);
        gates.push(gate);
      }
      const t = performance.now() / 1000;
      gates = gates.filter(gate => {
        gate.position.z += speed * dt;
        gate.userData.ring.rotation.z = t * 0.6;
        gate.userData.inner.rotation.z = -t * 1.1;
        gate.userData.swirl.rotation.z = t * 0.8;
        if (gate.position.z > 30) { scene.remove(gate); return false; }
        return true;
      });
    }

    function nearBoundary(arrivalM) {
      const z = root.DashRules.zoneAt(arrivalM);
      const b = BREATHER_M * speedScale();
      return (z.number > 1 && z.intoZone < b) || z.endMeters - arrivalM < b;
    }

    function checkZone() {
      const z = root.DashRules.zoneAt(meters());
      const key = z.index + ":" + z.loop;
      if (key === zoneKey) return;
      const crossing = zoneKey !== null;   // null at the start of a run
      zoneKey = key;
      scenery.setZone(z.zone.id, false, crossing);
      if (root.DashAudio) root.DashAudio.setZone(z.index);   // the ambient chord follows the zone
      hud.zoneBanner.innerHTML = "";
      if (crossing) {
        const pre = document.createElement("div"); pre.className = "pre"; pre.textContent = "ENTERING";
        hud.zoneBanner.append(pre);
        scenery.warp();
        sfx("warp");
        shake = Math.max(shake, 0.25);
        hud.zoneFlash.style.background = "#" + scenery.accent(z.zone.id).toString(16).padStart(6, "0");
        zoneFlashTimer = 0.9;
      }
      const title = document.createElement("div"); title.className = "title"; title.textContent = z.zone.name.toUpperCase();
      const sub = document.createElement("div"); sub.className = "sub";
      sub.textContent = "Zone " + (z.index + 1) + " of " + G.zones.length + (z.loop > 1 ? " · Loop " + z.loop : "");
      hud.zoneBanner.append(title, sub);
      hud.zoneBanner.classList.remove("pop"); void hud.zoneBanner.offsetWidth; hud.zoneBanner.classList.add("pop");
      bannerTimer = crossing ? 3.2 : 2.6;
    }

    // ---------- HUD ----------
    // Only touch the page when a value actually changes, to avoid layout work every frame
    function setText(el, text) { if (el._text !== text) { el._text = text; el.textContent = text; } }
    function updateHud(speed) {
      const m = meters();
      setText(hud.dist, m + " m");
      setText(hud.speed, "x" + ((speed || G.baseSpeed) / G.baseSpeed).toFixed(1));
      setText(hud.zoneLabel, zoneText(root.DashRules.zoneAt(m)));
      // Passing your best: celebrate once per run
      if (state === "playing" && !newBestShown && setup.bestToBeat > 0 && m > setup.bestToBeat) {
        newBestShown = true;
        hud.newBest.innerHTML = '<div class="nb-t">NEW BEST!</div><div class="nb-s">Past your ' + Number(setup.bestToBeat).toLocaleString() + " m</div>";
        hud.newBest.classList.remove("show"); void hud.newBest.offsetWidth; hud.newBest.classList.add("show");
        sfx("newBest");
        if (hooks.onNewBest) hooks.onNewBest(setup.bestToBeat);
      }
    }

    // ---------- Main loop ----------
    const clock = new THREE.Clock();
    const lookAt = new THREE.Vector3();

    function update(dt) {
      const now = performance.now();
      const playing = state === "playing";
      useRiderPose(state === "menu" && !celebrating ? "side" : "back");
      // Bigger flame while the rocket climbs (keyboard: holding rise; mouse/touch: moving up)
      const thrusting = playing && vel.y > 1;

      const speed = state === "dead" ? 0 : (playing ? baseSpeed() * pickups.speedFactor() : G.baseSpeed * 0.3);
      if (playing) runTime += dt;
      pickups.update(dt, speed, runTime, root.DashRules.zoneAt(meters()).zone.id, playing);
      const dashing = playing && pickups.dashing();
      document.body.classList.toggle("dashing", dashing);
      document.body.classList.toggle("slowmo", playing && pickups.slowed());
      if (flashTimer > 0) { flashTimer -= dt; hud.flash.style.opacity = Math.max(0, flashTimer / 0.5 * 0.8).toFixed(2); }

      scenery.update(dt, speed, G.rampSpeed);
      if (playing) { updateGates(dt, speed); checkZone(); }
      if (zoneFlashTimer > 0) { zoneFlashTimer -= dt; hud.zoneFlash.style.opacity = Math.max(0, zoneFlashTimer / 0.9 * 0.55).toFixed(2); }
      if (bannerTimer > 0) { bannerTimer -= dt; hud.zoneBanner.style.opacity = clamp(bannerTimer / 0.6, 0, 1).toFixed(2); }

      // Debris bits from crashes and smashed obstacles
      bits = bits.filter(b => {
        b.life -= dt;
        b.mesh.position.addScaledVector(b.v, dt);
        b.mesh.rotation.x += dt * 5;
        b.mesh.scale.setScalar(Math.max(b.life, 0.01));
        if (b.life <= 0) { scene.remove(b.mesh); return false; }
        return true;
      });

      // Flame and exhaust: bigger while thrusting
      const power = celebrating ? 0.85 : state === "dead" ? 0 : (playing ? 0.55 + (thrusting ? 0.45 : 0) + (dashing ? 1.2 : 0) : 0.5);
      flameMat.color.setHex(dashing ? 0x4fd1c5 : 0xffb84d);
      ramGlow.visible = dashing;
      if (dashing) ramGlow.material.opacity = 0.25 + Math.random() * 0.15;
      // Blink while protected after using a life
      if (playing) player.visible = !pickups.reviving() || Math.floor(now / 90) % 2 === 0;
      const flameLen = power * rand(0.85, 1.15);
      flame.scale.set(0.7 + power * 0.4, flameLen * 1.4, 0.7 + power * 0.4);
      flame.position.z = 1.42 + 0.35 * flameLen * 1.4;
      flame.visible = state !== "dead" || celebrating;
      if (state !== "dead") {
        player.updateMatrixWorld();
        emitAcc += dt * (playing ? 45 + (thrusting ? 35 : 0) : 25);
        while (emitAcc >= 1) { emitAcc -= 1; emitExhaust(thrusting); }
      }
      updateExhaust(dt);
      // Engine hum follows speed (updated a few times a second)
      engineTimer -= dt;
      if (engineTimer <= 0 && root.DashAudio) {
        engineTimer = 0.12;
        root.DashAudio.setEngine(playing, (baseSpeed() - G.baseSpeed) / (G.rampSpeed * 2), playing && pickups.dashing());
      }

      if (state === "ready" || state === "menu") {
        // Home screen: the rider poses at the side (or lower down on tall screens), slowly turning to show off.
        // Ready screen: it glides back to the centre.
        const showcase = state === "menu", wide = camera.aspect >= 1;
        const tx = showcase && wide ? 2.6 : 0, ty = showcase ? (wide ? (innerHeight < 500 ? 0.3 : -0.3) : tallHeroY()) : 0;
        const k = Math.min(1, dt * 3);
        player.position.x += (tx - player.position.x) * k;
        idleY += (ty - idleY) * k;
        player.position.y = idleY + Math.sin(now / 400) * 0.25;
        // Home screen: rocket angled away into the screen, nose up and to the left, with a gentle sway
        player.rotation.set(Math.sin(now / 900) * 0.05 + (showcase ? 0.12 : 0), showcase ? 0.35 + Math.sin(now / 1700) * 0.12 : 0, Math.sin(now / 700) * 0.08);
      }

      if (playing) {
        const ss = steerScale() * cardMod.steer;
        const step = STEER_ACCEL * ss * dt, move = { x: 0, y: 0 };
        if (steerMode === "keys") {
          // Keyboard: move while a key is held, stay put when released
          const tx = ((keys.ArrowRight || keys.KeyD ? 1 : 0) - (keys.ArrowLeft || keys.KeyA ? 1 : 0)) * STEER_SPEED * ss;
          const ty = ((keys.ArrowUp || keys.KeyW ? 1 : 0) - (keys.ArrowDown || keys.KeyS ? 1 : 0)) * MAX_UP * ss;
          vel.x += clamp(tx - vel.x, -step, step);
          vel.y += clamp(ty - vel.y, -step, step);
        } else if (steerMode === "touch") {
          // Touch: ease toward the finger's target (exponential, so no overshoot or wobble), capped at a top speed
          const a = 1 - Math.exp(-TOUCH_SMOOTH * dt), cap = TOUCH_MAX * ss * dt;
          const mx = clamp((pointerTarget.x - player.position.x) * a, -POINTER_SPEED_X * cap, POINTER_SPEED_X * cap);
          const my = clamp((pointerTarget.y - player.position.y) * a, -POINTER_SPEED_Y * cap, POINTER_SPEED_Y * cap);
          move.x = mx; move.y = my;
          // Velocity is kept (smoothed) only for the banking tilt
          vel.x += ((dt > 0 ? mx / dt : 0) - vel.x) * Math.min(1, dt * 12);
          vel.y += ((dt > 0 ? my / dt : 0) - vel.y) * Math.min(1, dt * 12);
        } else {
          // Mouse: fly toward the pointer
          const tx = clamp((pointerTarget.x - player.position.x) * POINTER_GAIN, -POINTER_SPEED_X * ss, POINTER_SPEED_X * ss);
          const ty = clamp((pointerTarget.y - player.position.y) * POINTER_GAIN, -POINTER_SPEED_Y * ss, POINTER_SPEED_Y * ss);
          const pstep = POINTER_ACCEL * ss * dt;
          vel.x += clamp(tx - vel.x, -pstep, pstep);
          vel.y += clamp(ty - vel.y, -pstep, pstep);
        }
        if (steerMode === "touch") { player.position.x += move.x; player.position.y += move.y; }
        else { player.position.x += vel.x * dt; player.position.y += vel.y * dt; }
        if (Math.abs(player.position.x) > BOUND_X) { player.position.x = Math.sign(player.position.x) * BOUND_X; vel.x = 0; }
        if (Math.abs(player.position.y) > BOUND_Y) { player.position.y = Math.sign(player.position.y) * BOUND_Y; vel.y = 0; }
        player.rotation.z = -vel.x * 0.04;            // bank into turns
        player.rotation.x = vel.y * 0.035;            // nose up while climbing

        distance += speed * dt;
        sinceSpawn += speed * dt;
        if (sinceSpawn >= nextSpacing) { sinceSpawn = 0; spawnGroup(spawnZ()); }
      }
      // The rider sits fixed in the cockpit: it moves with the rocket (it's in the same group) and, being a
      // flat sprite that always faces the camera, is turned to the rocket's exact roll every frame so it
      // tilts with the hull instead of staying upright and swinging against it.
      riderMat.rotation = player.rotation.z;
      if (playing || state === "ready") updateHud(speed);

      // Near-miss text fade
      if (nearTimer > 0) { nearTimer -= dt; hud.near.style.opacity = Math.max(0, nearTimer / 0.6).toFixed(2); }

      // Move obstacles, collide, detect near misses, clean up
      if (state !== "dead") {
        const px = player.position.x, py = player.position.y + HIT_OFFSET_Y, pz = player.position.z;
        for (const o of obstacles) {
          const pos = o.mesh.position;
          const prevZ = pos.z;
          pos.z += speed * dt;
          pos.x += o.vx * dt;
          pos.y += o.vy * dt;
          o.mesh.rotation.x += o.spin.x * dt;
          o.mesh.rotation.y += o.spin.y * dt;
          o.mesh.rotation.z += o.spin.z * dt;
          // Radar: glowing outline that shows through the dark and fog
          if (playing && pickups.radarOn()) {
            if (!o.ghost) { o.ghost = new THREE.Mesh(o.mesh.geometry, radarMat); o.mesh.add(o.ghost); }
            o.ghost.visible = true;
          } else if (o.ghost) o.ghost.visible = false;
          if (!playing || o.gone) continue;
          // Swept along this frame's move: at high speed (or a slow frame) an obstacle can jump from in front
          // of the rocket to behind it in one step, so use its closest approach, not just where it ended up.
          const zc = prevZ <= pz && pos.z >= pz ? pz : (Math.abs(pz - pos.z) < Math.abs(pz - prevZ) ? pos.z : prevZ);
          const dx = px - pos.x, dy = py - pos.y, dz = pz - zc;
          const r = HIT_R + o.hitR;
          if (dx * dx + dy * dy + dz * dz < r * r) {
            if (pickups.dashing() || pickups.reviving()) { smash(o); shake = Math.max(shake, 0.12); continue; }
            if (shields > 0) {   // from the Energy Shield card
              shields--;
              smash(o);
              obstacles.forEach(q => { if (!q.huge && q.mesh.position.z > -20) smash(q); });
              shake = Math.max(shake, 0.25);
              sfx("lifeUsed");
              continue;
            }
            if (pickups.tryUseLife()) {
              // Extra life: clear what's around the rocket and keep going
              obstacles.forEach(q => { if (q.mesh.position.z > -45) smash(q); });
              shake = Math.max(shake, 0.35);
              continue;
            }
            die(); break;
          }
          if (!o.passed && prevZ < pz && pos.z >= pz) {
            o.passed = true;
            const near = r + NEAR_MISS_MARGIN + cardMod.nearMargin;
            if (dx * dx + dy * dy < near * near) {
              nearMisses++;
              sfx("nearMiss");
              nearTimer = 0.6;
              hud.near.style.opacity = 1;
              shake = Math.max(shake, 0.08);
            }
          }
        }
        obstacles = obstacles.filter(o => {
          if (o.gone) return false;
          if (o.mesh.position.z > DESPAWN_Z) { scene.remove(o.mesh); return false; }
          return true;
        });
      }

      if (state === "playing") {   // still flying after the collisions above
        updateCardHud();
        if (setup.cards !== false && xp() >= root.DashCards.nextAt(picks)) openPick();
      }

      // Camera follows from behind and above; closer and lower on the home screen to show off the rider
      const home = state === "menu";
      const camX = player.position.x * (home ? 0.3 : camFollowX), camY = player.position.y * (home ? 0.3 : 0.6) + (home ? 1.9 : 2.7);
      camera.position.x += (camX - camera.position.x) * Math.min(1, dt * 6);
      camera.position.y += (camY - camera.position.y) * Math.min(1, dt * 6);
      // On the home screen the whole play area doesn't need to fit, so tall screens can come in close too
      const homeZ = camera.aspect >= 1 ? baseCamZ * 0.72 : 9;
      camera.position.z += ((home ? homeZ : baseCamZ) - camera.position.z) * Math.min(1, dt * 3);
      if (shake > 0) {
        shake -= dt;
        camera.position.x += rand(-0.3, 0.3) * Math.min(1, shake * 3);
        camera.position.y += rand(-0.3, 0.3) * Math.min(1, shake * 3);
      }
      lookAt.set(player.position.x * (home ? 0.45 : Math.max(0.8, camFollowX)), player.position.y * (home ? 0.6 : 0.8) + (home ? 0.4 : 0), -10);
      camera.lookAt(lookAt);
      const restY = home ? 1.9 : 2.7, restLook = home ? 0.4 : 0;
      scenery.followView(camera, -Math.atan2(restY - restLook, camera.position.z + 10));
      const speedRatio = playing ? Math.min(1.6, (baseSpeed() - G.baseSpeed) / (G.rampSpeed - G.baseSpeed)) : 0;
      const fov = 70 + speedRatio * 12 + (dashing ? 10 : 0) - (playing && pickups.slowed() ? 4 : 0);
      if (Math.abs(camera.fov - fov) > 0.01) { camera.fov += (fov - camera.fov) * Math.min(1, dt * 4); camera.updateProjectionMatrix(); }
    }

    // Adaptive quality: if the frame rate stays low, render fewer pixels (never goes back up)
    let perfTime = 0, perfFrames = 0;
    const fpsBox = /[?&]fps\b/.test(location.search) ? document.body.appendChild(document.createElement("div")) : null;
    if (fpsBox) fpsBox.style.cssText = "position:fixed;right:8px;bottom:8px;font:12px monospace;color:#9fe;z-index:50;pointer-events:none";
    function trackPerformance(raw) {
      if (raw > 0.25) return;                      // tab was hidden or the page paused
      perfTime += raw; perfFrames++;
      if (perfTime < 2) return;
      const fps = perfFrames / perfTime;
      if (fps < 45 && pixelRatio > 0.75) {
        pixelRatio = Math.max(0.75, pixelRatio - 0.25);
        renderer.setPixelRatio(pixelRatio);
      }
      if (fpsBox) fpsBox.textContent = fps.toFixed(0) + " fps, quality " + pixelRatio.toFixed(2);
      perfTime = perfFrames = 0;
    }

    // Prepare every material once now, so the first crash or debris doesn't freeze the game
    function warmUp() {
      const temp = [new THREE.Mesh(rockGeos[0], rockMat), new THREE.Mesh(rockGeos[1], radarMat)].concat(Object.values(debris).map(d => new THREE.Mesh(d.geo, d.mat)));
      ramGlow.visible = true;
      temp.forEach((m, i) => { m.position.set(i * 3 - 3, 0, -40); scene.add(m); });
      renderer.compile(scene, camera);
      renderer.render(scene, camera);
      temp.forEach(m => scene.remove(m));
      ramGlow.visible = false;
    }

    function frame() {
      requestAnimationFrame(frame);
      const raw = clock.getDelta();
      if (paused) { renderer.render(scene, camera); return; }   // frozen while paused and during the countdown
      trackPerformance(raw);
      update(Math.min(raw, 0.05));
      renderer.render(scene, camera);
    }
    camera.position.set(0, 2.7, baseCamZ);
    hud.root.style.display = "none";
    warmUp();
    frame();

    return {
      // opts: { bestToBeat, bankLives }
      configure(opts) {
        setup = Object.assign({}, setup, opts);
        if ("bankLives" in opts) pickups.setBank(opts.bankLives);
      },
      toReady, toMenu, start,
      setHeroScreenY(f) { heroScreenY = f; },
      get state() { return state; },
      // The run so far (for live quest progress), or null when not flying
      live() {
        if (state !== "playing") return null;
        const p = pickups.stats();
        return { meters: meters(), durationMs: (paused ? pausedAt : performance.now()) - runStartedAt, nearMisses, stardust: p.stardust, powerups: p.powerups, horns: p.horns, livesUsed: p.livesUsed };
      },
      pause, resume, endRun, celebrate, stopCelebrate,
      get paused() { return paused; },
      // Test hooks, used by the automated browser tests only
      _debug: { camera, rider, gates: () => gates, obstacles: () => obstacles, player, pickups, runTime: () => runTime, shields: () => shields, openPick,
        cards(on) { setup.cards = on; },
        speed: () => (state === "playing" ? baseSpeed() * pickups.speedFactor() : 0), newBestShown: () => newBestShown,
        setMeters(m) { distance = m * G.unitsPerMeter; }, spawnAt(x, y, z, huge) {
        const o = makeObstacle(); o.vx = o.vy = 0; o.huge = !!huge; o.mesh.position.set(x, y, z); scene.add(o.mesh); obstacles.push(o); return o;
      } },
    };
  }

  root.DashGame = { init };
})(window);
