"""Public multiview commands on synthetic data. No clips or weights required."""
import contextlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
import cv2 as cv

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"tools"))
sys.path.insert(0,str(Path(__file__).resolve().parent))
import solve_views as cli
from sfm_frames import prepare_sequence
from test_sfm_video import scene,anchors


class IndependentCommands(unittest.TestCase):
    """Exercise the real script without inheriting this suite's site packages."""
    script = Path(cli.__file__).resolve()

    def without_packages(self,*args):
        return subprocess.run([sys.executable,"-B","-E","-S",str(self.script),*args],
                              capture_output=True,text=True,timeout=30)

    def assert_setup_hint(self,process):
        self.assertEqual(process.returncode,2)
        self.assertEqual(process.stderr,"")
        data = json.loads(process.stdout)
        self.assertFalse(data["ok"])
        self.assertEqual(data["error"],"ImportError")
        self.assertIn("python -m pip install -r tools/requirements-sfm.txt",data["reason"])
        self.assertNotIn(str(self.script.parent),data["reason"])
        self.assertNotIn("PRIVATE",process.stdout)

    def test_help_without_site_packages(self):
        for mode in ([],["video"],["pair"],["align"]):
            with self.subTest(mode=mode):
                p = self.without_packages(*mode,"--help")
                self.assertEqual(p.returncode,0)
                self.assertEqual(p.stderr,"")
                self.assertIn("--config" if mode else "video,pair,align",p.stdout)

    def test_execution_without_site_packages(self):
        for args in (["video","PRIVATE.mp4"],
                     ["pair","PRIVATE.jpg","other.jpg","--config","PRIVATE.json"],
                     ["align","--config","PRIVATE.json"]):
            with self.subTest(mode=args[0]):
                self.assert_setup_hint(self.without_packages(*args))

    def test_imported_main_with_one_missing_dependency(self):
        # Keep installed dependencies available, then hide just the named one.
        code = ("import sys; sys.modules[sys.argv[1]]=None; import solve_views; "
                "sys.exit(solve_views.main(['video','PRIVATE.mp4']))")
        for package in ("numpy","cv2","scipy"):
            with self.subTest(missing=package):
                process = subprocess.run([sys.executable,"-B","-c",code,package],
                                         cwd=self.script.parent,capture_output=True,
                                         text=True,timeout=30)
                self.assert_setup_hint(process)


class PostfitSupport(unittest.TestCase):
    """BA may drop and renumber anonymous points independently in each refit."""
    @staticmethod
    def fit(indices=(0,1,2), omit=()):
        rows = [[v,j,100.25+i*10-v,140.+i/3] for v in range(3)
                for j,i in enumerate(indices) if (v,i) not in omit]
        return dict(ok=True,registered=[0,1,2],points=np.ones((len(indices),3)),
                    observations=np.array(rows),point_ids=[None]*len(indices))

    def compare(self,control,weighted,source=None):
        source = source or self.fit()
        sols = dict(automatic=source)
        evidence = np.ones(3,bool),np.array([.9,.5,.8]),dict(accepted=True,reason="supported")
        with patch("sfm_depth.check_reconstruction",return_value=evidence), \
             patch.object(cli,"refit_solution",side_effect=[source,control,weighted]):
            verdict = cli._with_depth(object(),[],sols,"automatic")
        self.assertIs(sols["automatic"],source)
        self.assertIs(sols["refit"],source)
        if verdict["accepted"]:
            self.assertIs(sols["depth_control"],control)
            self.assertIs(sols["depth"],weighted)
        else:
            # A failed comparison must not shrink the common holdout set.
            self.assertEqual(set(sols),{"automatic","refit"})
        return json.loads(cli.serialise(verdict))

    def test_same_observations_accept_reordered_anonymous_tracks(self):
        a,b = self.fit((0,2)),self.fit((2,0))
        b["observations"] = b["observations"][::-1]
        out = self.compare(a,b)
        self.assertTrue(out["accepted"])
        self.assertEqual(out["postfit_support"]["shared_observations"],6)
        self.assertEqual(out["postfit_support"]["shared_tracks"],2)

    def test_mismatched_registration_cannot_pass_with_matching_rows(self):
        out = self.compare(self.fit(),dict(self.fit(),registered=[0,1,2,3]))
        self.assertFalse(out["accepted"])
        self.assertFalse(out["postfit_support"]["same_views"])
        self.assertEqual(out["reason"],"changed_track_support")

    def test_reject_different_observations_even_at_equal_counts(self):
        for a,b,n in [(self.fit(),self.fit(omit=[(0,1)]),8),
                      (self.fit(omit=[(0,1)]),self.fit(omit=[(2,1)]),7),
                      (self.fit((0,1)),self.fit((0,2)),3)]:
            with self.subTest(shared=n):
                out = self.compare(a,b)
                self.assertFalse(out["accepted"])
                self.assertEqual(out["reason"],"changed_track_support")
                self.assertEqual(out["postfit_support"]["shared_observations"],n)

    def test_ambiguous_or_changed_source_measurements_fail_closed(self):
        for case in ("alias","duplicate","regrouped","moved"):
            src,a,b = self.fit(),self.fit(),self.fit()
            if case=="alias":
                src["observations"][0,2:] = src["observations"][1,2:]
            elif case=="duplicate":
                b["observations"][0] = b["observations"][1]
            elif case=="regrouped":
                b["observations"][:2,1] = [1,0]
            else:
                x = b["observations"][0,2]
                b["observations"][0,2] = np.nextafter(x,np.inf)
            with self.subTest(case=case):
                out = self.compare(a,b,src)
                self.assertFalse(out["accepted"])
                self.assertEqual(out["reason"],"unverifiable_track_support")


class ViewCommands(unittest.TestCase):
    def setUp(self):
        self.work = tempfile.TemporaryDirectory()
        self.addCleanup(self.work.cleanup)
        self.tmp = Path(self.work.name)
        self.ids = [11,17,26,32,49]
        self.inputs = dict(indices=self.ids,size=[800,544],focal_px=700.,dynamic=False)
        self.seed = {"controls":[dict(id=str(i),local=x,target=(2*np.array(x)+3).tolist())
                              for i,x in enumerate([[0,0,0],[2,0,0],[0,1,0],[0,0,3]])]}
        cv.setNumThreads(2)

    def data(self,name,d):
        f = self.tmp/name
        f.write_text(cli.serialise(d),encoding="utf8")
        return f

    def test_unknown_config_rejected_before_decode(self):
        with self.assertRaises(ValueError):
            cli.solve_clip(None,dict(self.inputs,observed=[]))
        with self.assertRaises(ValueError):
            cli.solve_clip(None,dict(fixed_intrinsics=True))

    def test_alignment_has_separate_error(self):
        obs = dict(observed=[dict(id="check",local=[1,1,1],target=[5,5,5.2])])
        cfg = self.data("input.json",self.seed)
        checks = self.data("observed.json",obs)
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            code = cli.main(["align","--config",str(cfg),"--checks",str(checks)])
        data = json.loads(output.getvalue())
        self.assertEqual(code,0)
        self.assertFalse(data["applied"])
        self.assertAlmostEqual(data["transform"]["scale"],2)
        self.assertAlmostEqual(data["check"]["median"],.2)
        self.assertNotIn(str(self.tmp),output.getvalue())

    def test_registration_check_must_be_new(self):
        for copied in (dict(id="0",local=[1,1,1],target=[5,5,5.2]),
                       dict(id="new",local=[0,0,0],target=[1,1,1])):
            with self.assertRaises(ValueError):
                cli.register_points(self.seed,self.data("check.json",dict(observed=[copied])))

    def test_no_check_access_when_frame_missing(self):
        q = dict(indices=self.ids[:-1],output_size=[800,544])
        with patch.object(cli,"prepare_video",return_value=([],[],q)):
            result = cli.solve_clip(None,self.inputs,checks=self.tmp/"missing.json")
        self.assertEqual(result["reason"],"labelled_frame_rejected")

    def test_planar_and_repeated_alignment_controls(self):
        flat = dict(controls=self.seed["controls"][:3])
        self.assertIn("planar_controls",cli.register_points(flat)["warnings"])
        self.assertEqual(cli.register_points(self.seed)["warnings"],[])
        first = flat["controls"][0]
        for conflict in (dict(id=" "),dict(id="０",local=[2,2,2],target=[7,7,7]),
                         dict(id="other"),dict(id="other",target=[1,3,3]),
                         dict(id="other",local=[1,3,3]),dict(id="other",role="test")):
            with self.assertRaises(ValueError):
                cli.register_points(dict(controls=[*flat["controls"],dict(first,**conflict)]))
        a = dict(id="new",local=[1,2,3],target=[5,7,9])
        with self.assertRaises(ValueError):
            cli.register_points(flat,self.data("check.json",dict(observed=[a,dict(a,id="another")])))

    def test_optional_model_cannot_destroy_solution_or_expose_path(self):
        broken = self.data("PRIVATE.onnx",dict(invalid=True))
        config = self.data("p.json",{})
        for weights in (broken,self.tmp/"missing.onnx"):
            out = io.StringIO()
            with patch.object(cli,"solve_clip",return_value=dict(ok=True)) as solve,contextlib.redirect_stdout(out):
                code = cli.main(["video","private.mp4","--config",str(config),"--model",str(weights)])
            self.assertEqual(code,0)
            self.assertIsNone(solve.call_args.kwargs["model"])
            data = json.loads(out.getvalue())
            self.assertEqual(data["depth"],dict(accepted=False,reason="depth_model_unavailable"))
            self.assertNotIn("PRIVATE",out.getvalue())
            self.assertNotIn(str(self.tmp),out.getvalue())

    def test_refit_failure_is_nonfatal(self):
        main = dict(ok=True)
        sols = dict(assisted=main)
        with patch.object(cli,"refit_solution",side_effect=ArithmeticError("private")):
            out = cli._with_depth(object(),[],sols,"assisted")
        self.assertFalse(out["accepted"])
        self.assertIs(sols["assisted"],main)
        self.assertNotIn("private",cli.serialise(out))

    def test_malformed_input_is_not_echoed(self):
        for unsafe in ("PRIVATE_TAG",10**420):
            self.seed["controls"][0]["local"][0]=unsafe
            config = self.data("bad.json",self.seed)
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                code = cli.main(["align","--config",str(config)])
            self.assertEqual(code,2)
            self.assertFalse(json.loads(out.getvalue())["ok"])
            self.assertNotIn(str(unsafe),out.getvalue())
        config.write_text('{"controls":[],"controls":[]}',encoding="utf-8")
        with self.assertRaises(ValueError):
            cli._read(config)

    def test_per_frame_exclusions_need_original_ids(self):
        for bad in (dict(per_frame={"0":[]}),dict(erode_px=True),dict(indices=[False,3,5])):
            with self.assertRaises(ValueError):
                cli.solve_clip("absent",dict(self.inputs,**bad))

    def test_automatic_and_depth_inputs_are_isolated_together(self):
        full = [cv.cvtColor(im,cv.COLOR_GRAY2BGR) for im in scene()]
        masks = [np.full(a.shape[:2],255,np.uint8) for a in full]
        for m in masks:
            m[:,400:] = 0
        q = dict(indices=self.ids,output_size=[800,544])
        self.assertTrue((full[0][:,400:]!=127).any())
        stub = dict(ok=False,registered=[],failed=list(range(len(full))),reason="test",report={})
        with patch.object(cli,"prepare_video",return_value=(full,masks,q)), \
             patch.object(cli,"solve_video",return_value=stub) as solve, \
             patch.object(cli,"_with_depth",return_value={}) as depth:
            cli.solve_clip("x",self.inputs,model=object())
        for stack in (solve.call_args.args[0],depth.call_args.args[1]):
            self.assertTrue(all((m[:,400:]==127).all() for m in stack))
        self.assertTrue((full[0][:,400:]!=127).any())

    def test_zoom_cannot_create_geometry(self):
        frames = [cv.cvtColor(im,cv.COLOR_GRAY2BGR) for im in scene('zoom')]
        q = prepare_sequence(frames,fps=25,indices=self.ids,dynamic=False)
        with patch.object(cli,"prepare_video",return_value=q):
            result = cli.solve_clip(None,self.inputs,geometry=True)
        self.assertFalse(result["ok"])
        self.assertNotIn('"geometry"',cli.serialise(result))

    def test_full_shot_with_original_ids(self):
        frames = [cv.cvtColor(im,cv.COLOR_GRAY2BGR) for im in scene()]
        q = prepare_sequence(frames,fps=30,indices=self.ids,dynamic=False)
        marks = [dict(r,view=self.ids[r["view"]]) for r in anchors()]
        with patch.object(cli,"prepare_video",return_value=q):
            result = cli.solve_clip(None,dict(self.inputs,training=marks),geometry=True)
        self.assertTrue(result["ok"],result["reason"])
        fit = json.loads(cli.serialise(result))["methods"]
        index = result["frame_index"]
        self.assertEqual(index["local_to_source"],self.ids)
        self.assertEqual((index["base"],index["unit"]),(0,"frame"))
        self.assertEqual(index["training"],"local")
        self.assertEqual(index["depth_calibrations"],"local")
        self.assertEqual(index["reported_views"],"source")
        self.assertEqual(set(fit),{"hand","automatic","assisted"})
        for value in fit.values():
            self.assertEqual(value["registered"],self.ids)
            self.assertEqual([r["view"] for r in value["geometry"]["cameras"]], self.ids)
            attempted = value["training"]["attempted_registration"]
            self.assertEqual(sorted(index["local_to_source"][i] for i in attempted),self.ids)

    def test_exclusion_is_predeclared(self):
        ids = [8,12,14]
        imgs = [np.zeros((160,240,3),np.uint8)]*3
        poses = dict(ok=True,registered=[0,1,2],principal_px=[120.,80.],focal_px=100.,
                     k1=0.,R=np.tile(np.eye(3),(3,1,1)),t=np.array([[1,0,0],[0,0,0],[-1,0,0]]))
        pts = [dict(view=i,id="reserved",uv=[x,115.]) for i,x in zip(ids,[140,120,100])]
        path = self.data("check.json",dict(observed=[pts[1]],support=[pts[0],pts[2]]))
        run = lambda fit,cfg:cli._evaluate({"baseline":poses},ids,path,fit,imgs,cfg)
        region = dict(roi=[0.,0.,1.,.6])
        metric = run([],region)["coverage"]["baseline"]
        self.assertLess(metric["median_px"],1e-7)
        with self.assertRaises(ValueError):
            run([],{})
        with self.assertRaises(ValueError):
            run([dict(pts[0],id="relabeled")],region)
        with self.assertRaises(ValueError):
            run([dict(pts[0],uv=[20,15])],region)
        for alias in ("reserved ","RESERVED","ｒeserved"):
            with self.assertRaises(ValueError):
                run([dict(pts[0],id=alias,uv=[20,15])],region)
        twin = [dict(p,id="another") for p in pts]
        self.data("check.json",dict(observed=[pts[1],twin[1]],support=[pts[0],pts[2],twin[0],twin[2]]))
        with self.assertRaises(ValueError):
            run([],region)


if __name__=="__main__":
    unittest.main()
