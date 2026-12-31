// The scene is static. Only camera changes, resizing and WebGL restoration redraw it.
// East, north, elevation in metres become X, -Z, Y in the renderer.
(() => {
  const T = THREE, data = CITY
  const world = document.querySelector('#world')
  const clean = new URLSearchParams(location.search).get('clean') === '1'
  const points = data.landmarks || []
  const limit = T.MathUtils.clamp, rad = Math.PI / 180
  const V = T.Vector3, home = [data.center[0], data.center[1]]
  const errors = []
  const renderer = new T.WebGLRenderer({ canvas: world, preserveDrawingBuffer: true })
  const gl = renderer.getContext()
  const scene = new T.Scene(), camera = new T.PerspectiveCamera(39, 1, .1, 2000)
  const bounds = new T.Box3()
  const parts = []
  let triangles = 0, terrain
  const sunDirection = new V(-.82, 1.11, .57).normalize()

  // Colours supplied by the scene author use the sRGB transfer curve.
  function linear(v) {
    return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4
  }
  for (const [name, source] of Object.entries(data.meshes)) {
    if (!source?.positions?.length) continue
    const positions = Float32Array.from(source.positions)
    if (positions.length % 9 || source.colors?.length !== positions.length) {
      throw new Error('Invalid triangle or colour count in ' + name)
    }
    const geometry = new T.BufferGeometry()
    geometry.setAttribute('position', new T.BufferAttribute(positions, 3))
    geometry.setAttribute('color', new T.BufferAttribute(Float32Array.from(source.colors, linear), 3))
    geometry.computeBoundingBox()
    bounds.union(geometry.boundingBox)
    geometry.computeVertexNormals()
    // Flat shading faces the eye. The shadow bias must face the sun even on
    // imported triangles with mixed winding.
    const n = geometry.attributes.normal.array
    for (let i = 0; i < n.length; i += 3) {
      if (n[i]*sunDirection.x + n[i+1]*sunDirection.y + n[i+2]*sunDirection.z < 0) {
        n[i] *= -1; n[i+1] *= -1; n[i+2] *= -1
      }
    }
    const bias = { roads: -2, water: -1, details: -3 }[name] || 0
    const water = name === 'water'
    const material = new T.MeshStandardMaterial({
      side: T.DoubleSide, flatShading: true, vertexColors: true,
      metalness: water ? .13 : 0, roughness: water ? .38 : .86,
      polygonOffset: !!bias, polygonOffsetFactor: 0, polygonOffsetUnits: bias
    })
    if (water) {
      // Stationary, world-anchored ripples. Fade out the narrow bands at distance.
      material.onBeforeCompile = program => {
        program.vertexShader = 'varying vec2 waterXZ;\n' + program.vertexShader.replace(
          '#include <begin_vertex>', '#include <begin_vertex>\nwaterXZ=position.xz;')
        program.fragmentShader = 'varying vec2 waterXZ;\n' + program.fragmentShader.replace(
          '#include <color_fragment>', `#include <color_fragment>
            vec2 p = waterXZ;
            float a = sin(p.y*2.9 + p.x*.62 + sin(p.x*.74 + p.y*.73));
            float b = sin(p.y*5.4 + sin(p.x*.67 - p.y*.22));
            float fine = 1. - smoothstep(.28,1.04,length(fwidth(p)));
            float glint = pow(max(0., a*.64 + b*.36), 7.) * fine;
            diffuseColor.rgb *= 1. + .04*sin(p.x*.18 + p.y*.32) + .038*a*fine;
            diffuseColor.rgb += glint * vec3(.06,.10,.10);`)
      }
    }
    const mesh = new T.Mesh(geometry, material)
    mesh.name = name
    mesh.receiveShadow = true
    mesh.castShadow = !water && name !== 'roads'
    if (name === 'terrain') terrain = mesh
    scene.add(mesh)
    parts.push(positions)
    triangles += positions.length / 9
  }
  if (bounds.isEmpty()) throw new Error('No scene triangles')
  const size = bounds.getSize(new V()), center = bounds.getCenter(new V())
  const span = Math.max(size.x, size.z, 1)
  const radius = Math.max(size.length() * .53, 1)
  const paper = 0xe6e9e1
  scene.background = new T.Color(paper)
  scene.fog = new T.Fog(paper)
  const sun = new T.DirectionalLight(0xffefd7, 2.77)
  sun.position.copy(center).addScaledVector(sunDirection, 2*radius)
  sun.target.position.copy(center)
  const sky = new T.HemisphereLight(0xf1f6ff, 0xffebd7, 1.42)
  const bounce = new T.DirectionalLight(0xc0e2ff, .47)
  bounce.position.set(.97, .4, -.46)
  scene.add(sun, sun.target, sky, bounce)
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = T.PCFSoftShadowMap
  renderer.shadowMap.autoUpdate = false
  renderer.shadowMap.needsUpdate = true
  sun.castShadow = true
  const shadow = sun.shadow
  const res = Math.min(renderer.capabilities.maxTextureSize, innerWidth < 640 ? 1536 : 3072)
  shadow.mapSize.set(res, res)
  Object.assign(shadow.camera, {
    left: -radius, right: radius, top: radius, bottom: -radius,
    near: radius*.85, far: radius*3.15
  })
  shadow.camera.updateProjectionMatrix()
  shadow.normalBias = 2*radius/res * 1.15
  shadow.bias = -1.26/res
  shadow.intensity = .91
  const ground = new T.Mesh(new T.PlaneGeometry(radius*18, radius*18),
    new T.ShadowMaterial({ color: 0x424a46, opacity: .20 }))
  ground.rotation.x = -Math.PI*.5
  ground.position.set(center.x, bounds.min.y - .05, center.z)
  ground.receiveShadow = true
  scene.add(ground)

  // One colour + depth pass, followed by a small screen-space contact kernel.
  // The shader rejects distant depth discontinuities rather than outlining roofs.
  const target = new T.WebGLRenderTarget(1, 1, {
    colorSpace: T.SRGBColorSpace, samples: Math.min(4, renderer.capabilities.maxSamples),
    depthTexture: new T.DepthTexture(1, 1, T.UnsignedIntType)
  })
  const uniforms = {
    base: { value: target.texture }, depthMap: { value: target.depthTexture },
    invSize: { value: new T.Vector2() }, clip: { value: new T.Vector2() },
    cone: { value: new T.Vector2() }, reach: { value: 1 }
  }
  const post = new T.Scene(), ortho = new T.OrthographicCamera(-1,1,1,-1,0,2)
  const grade = new T.ShaderMaterial({
    depthTest: false, depthWrite: false, uniforms,
    vertexShader: `
      varying vec2 st;
      void main(){ st = uv; gl_Position = vec4(position.xy,0.,1.); }
    `,
    fragmentShader: `
      varying vec2 st;
      uniform sampler2D base;
      uniform highp sampler2D depthMap;
      uniform vec2 cone, clip, invSize;
      uniform float reach;
      vec3 positionAt(vec2 uv) {
        float raw = texture2D(depthMap,uv).r;
        float z = clip.x * clip.y / mix(clip.y,clip.x,raw);
        return vec3((uv*2.-1.)*cone*z,-z);
      }
      void main() {
        vec3 rgb = texture2D(base,st).rgb;
        vec3 p = positionAt(st);
        vec3 n = normalize(cross(dFdx(p),dFdy(p)));
        float occlusion = 0.;
        if (-p.z < .98 * clip.y) {
          float mpp = max(.0001,-p.z * 2. * cone.y * invSize.y);
          float sizePx = clamp(reach/mpp,6.,35.);
          float radius = max(reach,sizePx*mpp);
          vec2 dir = vec2(.992,.126);
          mat2 spiral = mat2(-.73737,.67549,-.67549,-.73737);
          for (int i=0; i<16; i++) {
            float t = (float(i)+.5)/16.;
            vec2 offset = round(dir * (1. + sizePx*t*t));
            vec3 v = positionAt(st + invSize*offset) - p;
            float r = max(.00001,length(v));
            float tangent = max(0., dot(n,v)/r - .078);
            occlusion += tangent * (1.-smoothstep(.18,1.5,r/radius));
            dir = spiral * dir;
          }
        }
        float ao = min(.48,occlusion*.108);
        rgb *= 1. - ao * vec3(1.,.973,.945);
        vec2 frame = st-.5;
        rgb *= 1.012 - dot(frame,frame)*.123;
        gl_FragColor = vec4(rgb,1.);
        #include <colorspace_fragment>
      }
    `
  })
  post.add(new T.Mesh(new T.PlaneGeometry(2, 2), grade))

  let view, chosen = -1, pending = 0, lost = false, homePose, viewport
  const eye = new V(), aim = new V(), down = new T.Raycaster()
  down.ray.direction.set(0,-1,0)
  const halfFov = Math.tan(camera.fov*rad*.5)
  function resize() {
    const w = Math.max(1,innerWidth), h = Math.max(1,innerHeight)
    // Bound the multisampled buffers on high-DPI displays.
    const ratio = Math.min(devicePixelRatio || 1, 2, Math.sqrt(3.5e6/(w*h)))
    renderer.setPixelRatio(ratio)
    renderer.setSize(w,h,false)
    target.setSize(world.width,world.height)
    uniforms.invSize.value.set(1/world.width,1/world.height)
    camera.aspect = w/h
    uniforms.cone.value.set(camera.aspect*halfFov,halfFov)
    viewport = {width:w,height:h}
    homePose = fit()
  }

  // Maxima of the four frustum half-spaces give the exact projected fit,
  // including the tall parts of the skyline, at any aspect ratio.
  function fit() {
    const az = 45*rad, el = 35*rad
    const sinA = Math.sin(az), cosA = Math.cos(az), sinE = Math.sin(el), cosE = Math.cos(el)
    const kY = halfFov * .84, kX = kY * camera.aspect
    let l = -Infinity, r = l, t = l, b = l
    for (const arr of parts) for (let i=0; i<arr.length; i+=3) {
      const x = arr[i]-home[0], h = arr[i+1]-center.y, z = arr[i+2]+home[1]
      const f = x*sinA + z*cosA
      const depth = f*cosE + h*sinE
      const u = (x*cosA-z*sinA)/kX, v = (h*cosE-f*sinE)/kY
      r = Math.max(r,depth+u); l = Math.max(l,depth-u)
      t = Math.max(t,depth+v); b = Math.max(b,depth-v)
    }
    const dx = kX*(r-l)/2, dy = kY*(t-b)/2
    // Keep the orbit pivot above ground. A perspective fit can put the
    // optical axis far below the model, especially on a wide plan.
    const surface = terrain?.geometry.boundingBox.max.y ?? center.y
    const z = Math.min(surface,center.y)
    return { az, el, x:home[0], y:home[1], z, d:Math.max(l+r,t+b,2)/2,
      framing: [dx,dy,center.y-z] }
  }

  function draw() {
    if (pending) cancelAnimationFrame(pending)
    pending = 0
    if (lost) return
    const {x,y,z,d,az,el} = view
    aim.set(x,z,-y)
    if (view.framing) {
      const [dx,dy,height] = view.framing
      const w = T.MathUtils.smoothstep(d/homePose.d,.38,1)
        * Math.min(1,Math.sin(el)/Math.sin(homePose.el),Math.cos(el)/Math.cos(homePose.el))
      aim.x += w*(dx*Math.cos(az)-dy*Math.sin(az)*Math.sin(el))
      aim.z -= w*(dx*Math.sin(az)+dy*Math.cos(az)*Math.sin(el))
      aim.y += w*(height+dy*Math.cos(el))
    }
    eye.set(Math.cos(el)*Math.sin(az),Math.sin(el),Math.cos(el)*Math.cos(az))
    eye.multiplyScalar(d).add(aim)
    if (terrain && eye.y < terrain.geometry.boundingBox.max.y+1.5) {
      down.ray.origin.set(eye.x,bounds.max.y+2,eye.z)
      const first = down.intersectObject(terrain,false)[0]
      if (first) eye.y = Math.max(first.point.y+1.5,eye.y)
    }
    eye.y = Math.max(bounds.min.y+.5,eye.y)
    camera.position.copy(eye)
    camera.near = Math.max(.035,d*.0018)
    camera.far = d + 4*radius
    camera.lookAt(aim)
    camera.updateProjectionMatrix()
    scene.fog.near = d*.95
    scene.fog.far = d*.95 + Math.max(span*1.23, d*.91)
    uniforms.clip.value.set(camera.near,camera.far)
    uniforms.reach.value = limit(d*.011,1.6,12)
    renderer.setRenderTarget(target)
    renderer.render(scene,camera)
    renderer.setRenderTarget(null)
    renderer.render(post,ortho)
    updateControls()
  }

  function inspect() {
    const status = gl.getError()
    if (status) errors.push('WebGL ' + status)
    return { triangles, calls: parts.length, view:{...view}, selected:chosen, viewport,
      camera:{eye:eye.toArray(),target:aim.toArray(),fov:camera.fov,near:camera.near,far:camera.far},
      webgl:status, lost:gl.isContextLost(), errors:[...errors] }
  }
  function go(i=-1) {
    if (!Number.isInteger(i) || i < -1 || i >= points.length) throw new RangeError('Unknown viewpoint')
    const p = points[i]
    chosen = i
    view = p ? {x:p.x, y:p.y, z:p.z ?? 0, d:p.d ?? span*.45,
      el:p.el ?? 28*rad, az:p.az ?? 31*rad} : {...homePose}
    draw()
    return inspect()
  }

  function interact() {
    chosen = null
    if (!pending) pending = requestAnimationFrame(draw)
  }
  function orbit(x,y) {
    view.az = (view.az-x*.008)%(Math.PI*2)
    view.el = limit(view.el+y*.0065,7*rad,89*rad)
    interact()
  }
  function pan(x,y) {
    const {d,az,el} = view
    const m = 2*halfFov*d/viewport.height
    const across = -x*m, along = y*m/Math.max(.28,Math.sin(el))
    view.x = limit(view.x+Math.cos(az)*across-Math.sin(az)*along,bounds.min.x,bounds.max.x)
    view.y = limit(view.y+Math.sin(az)*across+Math.cos(az)*along,-bounds.max.z,-bounds.min.z)
    interact()
  }
  function zoom(factor) {
    view.d = limit(view.d * factor, Math.min(5,span*.08), homePose.d*2)
    interact()
  }
  const pointers = new Map()
  function sample() {
    const [a,b] = pointers.values()
    if (!b) return {...a, reach:0}
    return {x:(a.x+b.x)/2,y:(a.y+b.y)/2,reach:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y))}
  }
  world.onpointerdown = e => {
    closeMenu()
    world.setPointerCapture(e.pointerId)
    pointers.set(e.pointerId,{x:e.clientX,y:e.clientY})
    world.style.cursor = 'grabbing'
  }
  world.onpointermove = e => {
    if (!pointers.has(e.pointerId)) return
    const a = sample()
    pointers.set(e.pointerId,{x:e.clientX,y:e.clientY})
    const b = sample()
    if (b.reach) zoom(a.reach/b.reach)
    const move = (b.reach || e.shiftKey || e.buttons & 6) ? pan : orbit
    move(b.x-a.x,b.y-a.y)
  }
  world.onlostpointercapture = e => {
    pointers.delete(e.pointerId)
    if (!pointers.size) world.style.cursor = 'grab'
  }
  world.oncontextmenu = e => e.preventDefault()
  world.onwheel = e => {
    e.preventDefault()
    const delta = e.deltaY * [1,16,viewport.height][e.deltaMode]
    zoom(Math.exp(limit(delta*.0018,-.65,.65)))
  }
  window.addEventListener('keydown', e => {
    if (e.metaKey || e.altKey || e.ctrlKey) return
    const move = e.shiftKey ? pan : orbit
    const fn = {
      Escape:closeMenu, Home:()=>go(), '+':()=>zoom(.76), '=':()=>zoom(.76), '-':()=>zoom(1/.76),
      ArrowLeft:()=>move(24,0),ArrowRight:()=>move(-24,0),ArrowUp:()=>move(0,22),ArrowDown:()=>move(0,-22)
    }[e.key]
    if (fn) {e.preventDefault();fn()}
  })
  window.addEventListener('resize',() => {
    resize()
    if (chosen === -1) view = {...homePose}
    draw()
  })
  world.addEventListener('webglcontextlost',e => { e.preventDefault();lost = true;errors.push('Context lost') })
  world.addEventListener('webglcontextrestored',() => {
    lost = false
    renderer.shadowMap.needsUpdate = true
    draw()
  })

  const zh = data.lang === 'zh' || /[\u3400-\u9fff]/.test(data.title || '')
  const L = (en,cn) => zh ? cn : en
  let updateControls = () => {}, closeMenu = () => {}
  const css = document.createElement('style')
  css.textContent = `
    html,body { margin:0; overflow:hidden; background:#e6e9e1 }
    #world { position:fixed; inset:0; width:100%; height:100%; touch-action:none; cursor:grab }
    #atlas { --m:clamp(14px,2.4vw,32px); position:fixed; inset:0; pointer-events:none;
      color:#22352e; font:14px/1.3 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;
      user-select:none }
    #atlas button,#atlas nav { pointer-events:auto }
    #atlas button { color:inherit; background:transparent; border:0; cursor:pointer; font:inherit }
    #atlas button:focus-visible { outline:2px solid #93653b; outline-offset:-3px }
    #atlas .paper { background:#fffef7ef; border-radius:15px;
      box-shadow:0 2px 4px #162d2310, 0 6px 26px #162d2314, inset 0 0 0 1px #162d2312 }
    #atlas header { position:absolute; top:var(--m); left:var(--m);
      width:min(276px,calc(100vw - 100px)) }
    #atlas .switch { text-align:left; width:100%; padding:12px 44px 12px 16px; position:relative }
    #atlas strong,#atlas small { display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
    #atlas strong { font-size:17px; letter-spacing:-.025em; font-weight:650 }
    #atlas small { margin-top:3px; font-size:12px; color:#55665c }
    #atlas .switch:after { content:''; position:absolute; right:18px; top:42%; width:7px; height:7px;
      border:solid currentColor; border-width:0 1.7px 1.7px 0; transform:rotate(45deg) }
    #atlas [aria-expanded=true]:after { transform:translateY(3px) rotate(225deg) }
    #atlas nav { margin-top:7px; overflow:auto; max-height:calc(100dvh - 154px); padding:6px }
    #atlas nav button { display:block; width:100%; padding:12px; border-radius:10px; text-align:left }
    #atlas nav button:hover,#atlas aside button:hover { background:#173e3210 }
    #atlas nav [aria-current=true] { background:#1f4137; color:#fffffb }
    #atlas nav [aria-current=true]:hover { background:#2b574a }
    #atlas .north { width:48px; height:48px; border-radius:50%; position:absolute; right:var(--m);
      top:var(--m); display:grid; place-items:center }
    #atlas aside { position:absolute; right:var(--m); bottom:var(--m); display:flex; overflow:hidden }
    #atlas aside button { display:grid; place-items:center; font-size:22px; width:45px; height:45px }
    #atlas aside button+button { border-left:1px solid #162d2314 }
    #atlas footer { position:absolute; bottom:var(--m); left:var(--m); font-size:12px;
      text-shadow:0 1px 3px #fff; display:flex; gap:22px; align-items:flex-end }
    #atlas output { font-size:12px; text-align:center; font-variant-numeric:tabular-nums }
    #atlas output:after { content:''; display:block; height:5px; border:solid currentColor;
      border-width:0 1.5px 1.5px; margin-top:3px }
    #atlas footer span { color:#3f544a }
    @media(max-width:720px) { #atlas footer span {display:none} }
  `
  document.head.append(css)
  if (!clean) {
    const ui = document.createElement('div')
    ui.id = 'atlas'
    ui.innerHTML = `
      <header>
        <button class="paper switch" aria-expanded="false" aria-controls="views"><strong></strong><small></small></button>
        <nav class="paper" id="views" hidden></nav>
      </header>
      <button class="paper north">
        <svg viewBox="0 0 32 32" width="34" height="34" aria-hidden="true">
          <path d="M16 1 10 19 16 16 22 19Z" fill="#c95a3b"/>
          <path d="M16 31 10 19 16 16 22 19Z" fill="currentColor"/>
        </svg>
      </button>
      <footer><output></output><span></span></footer>
      <aside class="paper">
        <button><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
          <path d="M3 9V3H9M15 3H21V9M3 15V21H9M15 21H21V15"/></svg></button>
        <button>−</button><button>+</button>
      </aside>`
    document.body.append(ui)
    const $ = selector => ui.querySelector(selector)
    const overview = L('Overview','全景'), custom = L('Free view','自由视角')
    const picker = $('.switch'), menu = $('nav')
    $('strong').textContent = data.title
    $('footer span').textContent = L('Drag to orbit   ·   Shift + drag to pan   ·   Scroll to zoom',
      '拖动旋转　·　Shift 拖动平移　·　滚轮缩放')
    const toggle = open => {
      menu.hidden = !open
      picker.setAttribute('aria-expanded',String(open))
    }
    closeMenu = () => toggle(false)
    picker.onclick = () => toggle(menu.hidden)
    const labels = [overview,...points.map(p => p.name)]
    const choices = labels.map((name,index) => {
      const b = document.createElement('button')
      b.textContent = name
      b.onclick = () => { closeMenu(); go(index-1); picker.focus({preventScroll:true}) }
      menu.append(b)
      return b
    })
    const setAction = (b,title,fn) => {
      b.title = title
      b.setAttribute('aria-label',title)
      b.onclick = () => { closeMenu(); fn() }
    }
    setAction($('.north'),L('Face north','朝北'),() => {view.az=0;interact()})
    const [fitButton,outButton,inButton] = ui.querySelectorAll('aside button')
    setAction(fitButton,overview,() => go(-1))
    setAction(outButton,L('Zoom out','缩小'),() => zoom(1/.74))
    setAction(inButton,L('Zoom in','放大'),() => zoom(.74))
    updateControls = () => {
      $('small').textContent = chosen === null ? custom : labels[chosen+1]
      choices.forEach((b,i) => b.setAttribute('aria-current',String(chosen===i-1)))
      $('.north svg').style.transform = 'rotate('+view.az+'rad)'
      const mpp = eye.distanceTo(aim)*2*halfFov/viewport.height
      const base = 10**Math.floor(Math.log10(mpp*95))
      const distance = [5,2,1].find(i=>i*base/mpp<=95.001)*base
      $('output').textContent = +(distance.toPrecision(3))+' m'
      $('output').style.width = distance/mpp+'px'
    }
  }
  resize()
  go()
  window.cityView = {go,inspect}
})()
