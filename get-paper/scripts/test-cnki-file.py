#!/usr/bin/env python3
"""Offline tests for CNKI download identification."""
import importlib.util
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

SCRIPT = Path(__file__).with_name("validate-cnki-file.py")
spec = importlib.util.spec_from_file_location("cnki_file", SCRIPT)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class InspectTest(unittest.TestCase):
    def test_caj_family_is_only_signature_checked(self):
        with tempfile.TemporaryDirectory() as tmp:
            for signature, variant in [(b"CAJ", "CAJ"), (b"HN", "HN"),
                                       (b"KDH", "KDH"), (b"TEB", "TEB"),
                                       (b"\xc8\0\0\0", "C8")]:
                path = Path(tmp) / "paper.caj"
                path.write_bytes(signature + b"synthetic test data")
                result, code = module.inspect_file(path)
                self.assertEqual((code, result["format"], result["variant"]), (0, "caj", variant))
                self.assertEqual(result["status"], "recognized_unverified")

    def test_html_is_not_a_paper(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "paper.pdf"
            path.write_text("<html>安全验证</html>")
            result, code = module.inspect_file(path)
            self.assertEqual((code, result["reason"]), (2, "unknown_format"))

    def test_pdf_requires_real_parser(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "paper.caj"
            path.write_bytes(b"%PDF-1.7\ncorrupt")
            with patch.object(module.shutil, "which", return_value=None):
                result, code = module.inspect_file(path)
                self.assertEqual((code, result["reason"]), (3, "pdftotext_missing"))
            with patch.object(module.shutil, "which", return_value="/fake/pdftotext"), \
                 patch.object(module.subprocess, "run") as run:
                run.return_value.returncode = 1
                result, code = module.inspect_file(path)
                self.assertEqual((code, result["reason"]), (2, "pdf_parse_failed"))
                run.return_value.returncode = 0
                result, code = module.inspect_file(path)
                self.assertEqual((code, result["format"], result["status"]), (0, "pdf", "valid"))

    def test_missing_file(self):
        result, code = module.inspect_file(Path("/nonexistent-cnki-test-file"))
        self.assertEqual((code, result["reason"]), (2, "read_error"))

    def test_captcha_html_with_caj_extension_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "thesis.caj"
            path.write_bytes(b"<html><title>Captcha</title></html>")
            result, code = module.inspect_file(path)
            self.assertEqual((code, result["reason"]), (2, "unknown_format"))


if __name__ == "__main__":
    unittest.main()
