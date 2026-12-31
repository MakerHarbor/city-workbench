"""Render a transparent Cycles landmark layer from a verified City Workbench scene.
Run in Blender background mode. Inputs are local geometry and measurement data.
"""
import sys, math, json, gzip, base64, re, time, hashlib
from pathlib import Path
import bpy
from mathutils import Vector

folder, output, cameras, pixels, samples, *opts = sys.argv[sys.argv.index('--')+1:]
folder=Path(folder).resolve()
out=Path(output).resolve()
out.mkdir(parents=True,exist_ok=True)
width=int(pixels)
assert width%16==0 and 320<=width<=7680 and 1<=int(samples)<=512
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
model=folder/'landmarks.glb'
scene_file=folder/'dusk.html'
manifest=json.loads((folder/'dusk-manifest.json').read_text())['sha256']
for f in [scene_file,model,folder/'dusk.json']:
    if sha(f)!=manifest[f.name]:raise ValueError('Asset does not match scene manifest')
stage=json.loads(gzip.decompress(base64.b64decode(re.search(b'id="district-data">([^<]+)',scene_file.read_bytes())[1])))
sky=Path(__file__).resolve().parent.parent/'assets/dusk.hdr'
assert sha(sky)==json.loads((folder/'dusk.json').read_text())['inputs']['sky']
probes=next((Path(s[7:]).resolve() for s in opts if s.startswith('probes=')),None)
if probes:
    source=json.loads((probes/'qa.json').read_text())
    if source['source']!=sha(scene_file) or source['errors']:raise ValueError('Outdated environment capture')
    for level in ['low','high']:
        if sha(probes/(level+'.hdr'))!=source['environments'][level]['sha256']:raise ValueError('Invalid probe '+level)
bpy.ops.wm.read_factory_settings(use_empty=True)
scene=bpy.context.scene
scene.render.engine='CYCLES'
device='CPU'
try:
    if 'cpu' in opts:raise KeyError('CPU requested')
    prefs=bpy.context.preferences.addons['cycles'].preferences
    for backend in (['METAL'] if sys.platform=='darwin' else ['OPTIX','CUDA','HIP']):
        try:
            prefs.compute_device_type=backend
            prefs.refresh_devices()
            if not any(d.type==backend for d in prefs.devices):continue
            for d in prefs.devices:d.use=d.type==backend
            scene.cycles.device='GPU'
            device=backend
            break
        except (RuntimeError,TypeError):pass
except KeyError:pass
scene.cycles.samples=int(samples)
scene.cycles.use_adaptive_sampling=True
scene.cycles.adaptive_threshold=.026
scene.cycles.use_denoising=True
scene.cycles.max_bounces=5
scene.cycles.glossy_bounces=3
scene.cycles.diffuse_bounces=2
scene.cycles.transparent_max_bounces=6
scene.cycles.sample_clamp_indirect=3
scene.render.use_persistent_data=True
scene.render.resolution_x=width
scene.render.resolution_y=width*9//16
scene.render.resolution_percentage=100
scene.render.film_transparent=True
scene.render.image_settings.file_format='PNG'
scene.render.image_settings.color_mode='RGBA'
scene.render.image_settings.color_depth='8'
scene.view_settings.view_transform='AgX'
scene.view_settings.look='AgX - Medium High Contrast'
scene.view_settings.exposure=float(opts[0]) if opts else 0
world=scene.world=bpy.data.worlds.new('Local environment')
world.use_nodes=True
tree=world.node_tree
tex=tree.nodes.new('ShaderNodeTexEnvironment')
tex.image=bpy.data.images.load(str(sky))
mapping=tree.nodes.new('ShaderNodeMapping')
coords=tree.nodes.new('ShaderNodeTexCoord')
tree.links.new(coords.outputs['Generated'],mapping.inputs[0])
tree.links.new(mapping.outputs[0],tex.inputs[0])
tree.links.new(tex.outputs[0],tree.nodes['Background'].inputs[0])
tree.nodes['Background'].inputs[1].default_value=.74
if probes:
    # Partial atmospheric white balance on the HDR probe only. Keep direct sun warm.
    chroma=tree.nodes.new('ShaderNodeHueSaturation')
    tree.links.new(tex.outputs[0],chroma.inputs['Color'])
    tree.links.new(chroma.outputs['Color'],tree.nodes['Background'].inputs[0])
def worldcoord(a):return Vector((a[0],-a[2],a[1]))
sun=worldcoord(stage['sun']).normalized()
mapping.inputs['Rotation'].default_value[2]=math.pi*(1-2*.60)-math.atan2(sun.y,sun.x)
lamp=bpy.data.lights.new('Late afternoon','SUN')
lamp.energy=3.15 if probes else 3.45
lamp.color=(1.,.74,.535) if probes else (1.,.75,.52)
lamp.angle=math.radians(.82)
key=bpy.data.objects.new('Key',lamp)
scene.collection.objects.link(key)
key.rotation_euler=(-sun).to_track_quat('-Z','Y').to_euler()
bpy.ops.import_scene.gltf(filepath=str(model),merge_vertices=False)
count=0
for ob in list(scene.objects):
    if ob.type!='MESH':continue
    count+=len(ob.data.polygons)
    for mat in ob.data.materials:
        t=mat.node_tree
        p=next(n for n in t.nodes if n.type=='BSDF_PRINCIPLED')
        name=mat.name
        if 'vision-glass' in name:
            # Treat a facade pane as a thin reflective coating, with clear sight
            # through to the actual geometry behind it.
            p.inputs['Alpha'].default_value=.605 if probes else .53
            p.inputs['Metallic'].default_value=.89
            p.inputs['Roughness'].default_value=.063 if probes else .086
            p.inputs['Coat Weight'].default_value=.42
            p.inputs['Coat Roughness'].default_value=.047
            p.inputs['Coat IOR'].default_value=1.53
        if any(k in name for k in ('aluminium','frames','column','bevel','steel','ribs','roof panels','glass','curtain wall')):
            noise=t.nodes.new('ShaderNodeTexNoise')
            coord=t.nodes.new('ShaderNodeTexCoord')
            t.links.new(coord.outputs['Object'],noise.inputs['Vector'])
            noise.inputs['Scale'].default_value=.37 if 'glass' in name else 2.1
            noise.inputs['Detail'].default_value=2.2
            noise.inputs['Roughness'].default_value=.6
            bump=t.nodes.new('ShaderNodeBump')
            bump.inputs['Strength'].default_value=.12
            bump.inputs['Distance'].default_value=.037 if 'glass' in name else .016
            t.links.new(noise.outputs['Fac'],bump.inputs['Height'])
            t.links.new(bump.outputs[0],p.inputs['Normal'])
            if 'roof panels' in name:
                p.inputs['Metallic'].default_value=.32
                p.inputs['Roughness'].default_value=.33
            if 'column' in name or 'bevel' in name:p.inputs['Roughness'].default_value=.225
expected=json.loads((folder/'dusk.json').read_text())['structureTriangles']
if count!=expected:raise ValueError((count,expected))

# Invisible to the lens, but present in shadows, bounce light and reflections.
verts=[]; faces=[]
def block(h,points,cap):
    first=len(verts)
    n=len(points)
    verts.extend((x,y,z) for z in (0,h) for x,y in points)
    faces.extend(tuple(first+n+i for i in tri) for tri in cap)
    for k in range(n):
        a,b=first+k,first+(k+1)%n
        faces.append((a,b,b+n,a+n))
for i,item in enumerate(stage['context']):
    if i not in stage['excludeIndices']:block(*item[:3])
for item in stage['horizon']:
    if item[0]>65:block(*item[:3])
def proxy(name,vertices,polygons,col,metal):
    g=bpy.data.meshes.new(name)
    g.from_pydata(vertices,[],polygons)
    ob=bpy.data.objects.new(name,g)
    scene.collection.objects.link(ob)
    ob.visible_camera=False
    m=bpy.data.materials.new(name)
    m.use_nodes=True
    p=m.node_tree.nodes.get('Principled BSDF')
    p.inputs['Base Color'].default_value=(*col,1)
    p.inputs['Metallic'].default_value=metal
    p.inputs['Roughness'].default_value=.29
    ob.data.materials.append(m)
proxy('City bounce',verts,faces,(.115,.163,.224),.31)
proxy('Ground bounce',[(x,y,-.01) for x,y in [(-8000,-8000),(8000,-8000),(8000,8000),(-8000,8000)]],[(0,1,2,3)],(.08,.108,.094),.04)
camdata=bpy.data.cameras.new('Matched perspective')
cam=bpy.data.objects.new('Survey',camdata)
scene.collection.objects.link(cam);scene.camera=cam
camdata.sensor_fit='HORIZONTAL'
camdata.clip_start=.7
camdata.clip_end=32000
records=[]
for idx in map(int,cameras.split(',')):
    shot=stage['cameras'][idx]
    illumination={}
    if probes:
        # Baked in Blender's world convention. Low and high maps exclude both landmarks.
        level='high' if shot['target'][1]>stage['probe'][2]*.5 else 'low'
        skyfile=probes/(level+'.hdr')
        tex.image=bpy.data.images.load(str(skyfile),check_existing=True)
        tex.image.colorspace_settings.name='Linear Rec.709'
        mapping.inputs['Rotation'].default_value[2]=0.
        chroma.inputs['Saturation'].default_value=.85 if level=='high' else .45
        tree.nodes['Background'].inputs[1].default_value=2.56 if level=='high' else 3.45
        illumination={'environment':level,'probeSha256':sha(skyfile),'viewer':sha(scene_file)}
    cam.location=worldcoord(shot['eye'])
    cam.rotation_euler=(worldcoord(shot['target'])-cam.location).to_track_quat('-Z','Y').to_euler()
    camdata.lens=camdata.sensor_width/(2*math.tan(math.radians(shot['fov'])*.5)*16/9)
    file=out/('ray-'+str(idx)+'.png')
    scene.render.filepath=str(file)
    start=time.monotonic()
    print('BEGIN',idx,device,flush=True)
    bpy.ops.render.render(write_still=True)
    records.append(dict(camera=idx,shot=shot,seconds=round(time.monotonic()-start,3),sha256=sha(file),**illumination))
    (out/'trace.json').write_text(json.dumps(dict(version=bpy.app.version_string,source=sha(model),device=device,triangles=count,samples=int(samples),width=width,exposure=scene.view_settings.exposure,records=records),indent=2))
    print('TRACE',idx,device,records[-1]['seconds'],flush=True)
