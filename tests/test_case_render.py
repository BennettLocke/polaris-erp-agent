"""Run with SJAGENT_RUN_CASE_EPS_TESTS=1 to exercise the real Debian sandbox."""

from io import BytesIO
import os
from pathlib import Path
import struct
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from PIL import Image, ImageCms, JpegImagePlugin

from src.services.business import case_render as renderer


_EPS = b"""%!PS-Adobe-3.0 EPSF-3.0
%%BoundingBox: 10 20 210 120
%%EndComments
1 0 0 setrgbcolor 10 20 100 100 rectfill
0 setgray /Helvetica findfont 12 scalefont setfont 20 35 moveto (EPS) show
showpage
%%EOF
"""


class CaseRenderTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        self.source = self.folder / "upload.tmp"
        self.output = self.folder / "final.jpg"

    def render(self, extension):
        return renderer.render_case(self.source, extension, self.output)

    def test_static_formats_dimensions_and_encoding(self):
        reference = BytesIO()
        Image.new("RGB", (8, 8)).save(reference, "JPEG", quality=95)
        with Image.open(reference) as jpeg:
            tables = jpeg.quantization
        for extension, fmt in ((".jpg", "JPEG"), (".jpeg", "JPEG"), (".png", "PNG"), (".webp", "WEBP")):
            with self.subTest(extension=extension):
                Image.new("RGB", (37, 15), "green").save(self.source, fmt)
                original = self.source.read_bytes()
                self.assertEqual(self.render(extension), (37, 15))
                self.assertEqual(original, self.source.read_bytes())
                with Image.open(self.output) as image:
                    self.assertEqual((image.format, image.mode, image.size), ("JPEG", "RGB", (37, 15)))
                    self.assertEqual(JpegImagePlugin.get_sampling(image), 0)
                    self.assertEqual(image.quantization, tables)
                    icc = ImageCms.ImageCmsProfile(BytesIO(image.info["icc_profile"]))
                    self.assertIn("srgb", ImageCms.getProfileDescription(icc).lower())

    def test_alpha_and_profile(self):
        profile = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
        for fmt in ("PNG", "WEBP"):
            with self.subTest(fmt=fmt):
                image = Image.new("RGBA", (80, 40), (255, 0, 0, 128))
                image.paste((0, 0, 0, 0), (0, 0, 40, 40))
                image.save(self.source, fmt, icc_profile=profile, lossless=True)
                self.render("." + fmt.lower())
                with Image.open(self.output) as result:
                    self.assertEqual(result.getpixel((10, 10)), (255, 255, 255))
                    for value, expected in zip(result.getpixel((60, 10)), (255, 127, 127)):
                        self.assertAlmostEqual(value, expected, delta=3)

    def test_palette_transparency_and_cmyk(self):
        image = Image.new("P", (8, 8))
        image.putpalette([0, 0, 0])
        image.save(self.source, "PNG", transparency=0)
        self.render(".png")
        with Image.open(self.output) as result:
            self.assertEqual(result.getpixel((0, 0)), (255, 255, 255))
        Image.new("CMYK", (8, 8), (0, 255, 255, 0)).save(self.source, "JPEG")
        self.render(".jpeg")
        with Image.open(self.output) as result:
            self.assertGreater(result.getpixel((0, 0))[0], 250)
            self.assertLess(sum(result.getpixel((0, 0))[1:]), 5)

    def test_orientation_and_downscale(self):
        exif = Image.Exif()
        exif[274] = 6
        Image.new("RGB", (5000, 100)).save(self.source, "JPEG", exif=exif)
        self.assertEqual(self.render(".jpg"), (80, 4000))
        with Image.open(self.output) as image:
            self.assertEqual(image.size, (80, 4000))
            self.assertFalse(image.getexif())

    def test_bad_inputs_and_limits(self):
        Image.new("RGB", (20, 10)).save(self.source, "PNG")
        for extension in (".jpeg", ".webp", ".eps", ".gif", ".PNG"):
            with self.subTest(extension=extension), self.assertRaises(ValueError):
                self.render(extension)
        with patch.object(renderer, "_MAX_PIXELS", 199), self.assertRaisesRegex(ValueError, "像素"):
            self.render(".png")
        self.assertEqual(renderer._MAX_BYTES, 50 * 1024 * 1024)
        with patch.object(renderer, "_MAX_BYTES", 10), self.assertRaisesRegex(ValueError, "50 MB"):
            self.render(".png")
        with self.assertRaises(ValueError):
            renderer.render_case(self.source, ".png", self.source)
        self.source.write_bytes(b"\x89PNG\r\n\x1a\nbroken")
        with self.assertRaises(ValueError):
            self.render(".png")
        self.assertFalse(self.output.exists())

    def test_save_failure_leaves_old_output_and_source(self):
        Image.new("RGB", (10, 20)).save(self.source, "PNG")
        self.output.write_bytes(b"old")
        with patch.object(Image.Image, "save", side_effect=OSError), self.assertRaisesRegex(ValueError, "保存"):
            self.render(".png")
        self.assertEqual(self.output.read_bytes(), b"old")
        self.assertCountEqual(self.folder.iterdir(), [self.source, self.output])

    def test_bad_eps_rejected_before_launch(self):
        with patch.object(subprocess, "run") as run:
            for data in (b"%!PS\nshowpage", b"%PDF-1.4", b"\xc5\xd0\xd3\xc6",
                         _EPS.replace(b"210 120", b"-100 120"), _EPS.replace(b"210", b"nan"),
                         _EPS.replace(b"BoundingBox", b"NotABox")):
                self.source.write_bytes(data)
                with self.assertRaisesRegex(ValueError, "EPS"):
                    self.render(".eps")
            run.assert_not_called()

    def test_non_linux_rejected(self):
        self.source.write_bytes(_EPS)
        with patch.object(subprocess, "run") as run, patch.object(renderer.sys, "platform", "win32"):
            with self.assertRaisesRegex(ValueError, "沙箱"):
                self.render(".eps")
            run.assert_not_called()

    @patch.object(os, "geteuid", return_value=0, create=True)
    @patch.object(renderer.sys, "platform", "linux")
    def test_root_requires_safe_nobody(self, _uid):
        self.source.write_bytes(_EPS)
        pwd = Mock()
        pwd.getpwnam.side_effect = [KeyError(), SimpleNamespace(pw_uid=0, pw_gid=1),
                                    SimpleNamespace(pw_uid=1, pw_gid=0)]
        with patch.dict("sys.modules", pwd=pwd), patch.object(subprocess, "run") as run:
            for _ in range(3):
                with self.assertRaisesRegex(ValueError, "nobody"):
                    self.render(".eps")
            run.assert_not_called()

    @patch.object(os, "geteuid", return_value=0, create=True)
    @patch.object(renderer.sys, "platform", "linux")
    def test_root_drops_groups_and_passes_only_readonly_input(self, _uid):
        self.source.write_bytes(_EPS)
        pwd = Mock()
        pwd.getpwnam.return_value = SimpleNamespace(pw_uid=65534, pw_gid=65533)

        def check_drop(command, **kwargs):
            self.assertEqual(kwargs["user"], 65534)
            self.assertEqual(kwargs["group"], 65533)
            self.assertEqual(kwargs["extra_groups"], [])
            self.assertEqual(kwargs["cwd"], "/")
            fd, = kwargs["pass_fds"]
            index = command.index("--ro-bind-data")
            self.assertEqual(command[index + 1:index + 3], [str(fd), "/input.eps"])
            self.assertNotIn(str(self.folder), " ".join(command))
            self.assertEqual(os.read(fd, 1024), _EPS)
            with self.assertRaises(OSError):
                os.write(fd, b"!")
            raise PermissionError()

        with patch.dict("sys.modules", pwd=pwd), patch.object(subprocess, "run", side_effect=check_drop) as run:
            with self.assertRaisesRegex(ValueError, "沙箱"):
                self.render(".eps")
            pwd.getpwnam.assert_called_once_with("nobody")
            run.assert_called_once()
        self.assertEqual(self.source.read_bytes(), _EPS)
        self.assertFalse(self.output.exists())

    @patch.object(os, "geteuid", return_value=1000, create=True)
    @patch.object(renderer.sys, "platform", "linux")
    def test_isolated_command_and_dos_preview(self, _uid):
        self.source.write_bytes(struct.pack("<4sII18x", b"\xc5\xd0\xd3\xc6", 30, len(_EPS)) + _EPS)

        def success(command, **kwargs):
            self.assertEqual(command[0], "/usr/bin/bwrap")
            for arg in ("--unshare-net", "--unshare-user", "--unshare-pid", "--cap-drop",
                        "--die-with-parent", "--remount-ro", "--size", "/etc/ghostscript",
                        "/var/lib/ghostscript", "/usr/share/color/icc/ghostscript",
                        "/usr/bin/prlimit", "/usr/bin/gs", "-dSAFER", "-dEPSCrop",
                        "-dGraphicsAlphaBits=4", "-dTextAlphaBits=4", "-r1440.00000000"):
                self.assertIn(arg, command)
            for option in ("--cpu=", "--as=", "--fsize=", "--nofile=", "--nproc="):
                self.assertTrue(any(arg.startswith(option) for arg in command))
            self.assertNotIn("--bind", command)
            for key in ("user", "group", "extra_groups"):
                self.assertNotIn(key, kwargs)
            self.assertEqual(kwargs["env"], {})
            self.assertTrue(kwargs["check"])
            self.assertGreater(kwargs["timeout"], 0)
            kwargs["stdout"].write(b"P6\n2 1\n255\n\xff\x00\x00\xff\xff\xff")

        with patch.object(subprocess, "run", side_effect=success) as run:
            self.assertEqual(self.render(".eps"), (2, 1))
            run.assert_called_once()
            self.assertTrue(run.call_args.kwargs["stdout"].closed)
        self.assertCountEqual(self.folder.iterdir(), [self.source, self.output])

    @patch.object(os, "geteuid", return_value=1000, create=True)
    @patch.object(renderer.sys, "platform", "linux")
    def test_eps_failure_never_retries_unconfined(self, _uid):
        self.source.write_bytes(_EPS)
        for failure, message in ((FileNotFoundError(), "沙箱"), (subprocess.TimeoutExpired("gs", 30), "超时"),
                                 (subprocess.CalledProcessError(1, "bwrap"), "渲染失败")):
            with patch.object(subprocess, "run", side_effect=failure) as run:
                with self.assertRaisesRegex(ValueError, message):
                    self.render(".eps")
                run.assert_called_once()
                self.assertTrue(run.call_args.kwargs["stdout"].closed)
        self.assertEqual(list(self.folder.iterdir()), [self.source])

    @unittest.skipUnless(os.getenv("SJAGENT_RUN_CASE_EPS_TESTS") == "1", "requires Debian sandbox")
    def test_real_eps(self):
        self.folder.chmod(0o700)
        self.source.write_bytes(_EPS)
        self.source.chmod(0o600)
        self.assertEqual(self.render(".eps"), (4000, 2000))
        with Image.open(self.output) as image:
            self.assertEqual(image.size, (4000, 2000))
            self.assertGreater(image.getpixel((1000, 1000))[0], 250)
            self.assertLess(sum(image.getpixel((1000, 1000))[1:]), 5)
            self.assertEqual(image.getpixel((3000, 1000)), (255, 255, 255))
        self.assertEqual(self.source.read_bytes(), _EPS)
        self.assertCountEqual(self.folder.iterdir(), [self.source, self.output])


if __name__ == "__main__":
    unittest.main()
