#!/usr/bin/env python3
from concurrent.futures import ThreadPoolExecutor
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import time
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('openreview_api', Path(__file__).with_name('openreview-api.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class CredentialsTest(unittest.TestCase):
    def test_macos_isolated_entry_and_password_from_stdin(self):
        with patch.object(module.sys, 'platform', 'darwin'), patch.object(
                module, 'run_secret', side_effect=['', '{"username":"test-user","password":"test-password"}']) as run:
            module.save_credentials('test-user', 'test-password')
            args, command = run.call_args_list[0].args
            self.assertEqual(args, ['security', '-q', '-i'])
            prefix, payload = command.strip().rsplit(' ', 1)
            self.assertEqual(prefix, 'add-generic-password -s get-paper-openreview -a credentials -U -X')
            self.assertEqual(json.loads(bytes.fromhex(payload)), {'username': 'test-user', 'password': 'test-password'})
            self.assertNotIn('test-password', args)

    def test_linux_separate_entry(self):
        data = json.dumps({'username': 'test-user', 'password': 'test-password'})
        with patch.object(module.sys, 'platform', 'linux'), patch.object(module, 'run_secret', return_value=data) as run:
            self.assertEqual(module.load_credentials()['username'], 'test-user')
            self.assertEqual(run.call_args.args[0], ['secret-tool', 'lookup', 'service', 'get-paper-openreview', 'account', 'credentials'])

    def test_windows_dpapi_file(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(module.sys, 'platform', 'win32'), \
                patch.object(module, 'CONF_DIR', Path(temp)), \
                patch.object(module, 'DPAPI_FILE', Path(temp) / 'openreview-credentials.bin'), \
                patch.object(module, 'dpapi', side_effect=lambda data, encrypt: b'encrypted' if encrypt else b'{"username":"test-user","password":"test-password"}'):
            module.save_credentials('test-user', 'test-password')
            self.assertEqual(module.DPAPI_FILE.read_bytes(), b'encrypted')
            self.assertEqual(module.load_credentials()['username'], 'test-user')

    def test_missing_credentials_do_not_fall_back_to_sso(self):
        with patch.object(module.sys, 'platform', 'darwin'), patch.object(module, 'run_secret', return_value=''):
            with self.assertRaisesRegex(RuntimeError, 'OpenReview credentials unavailable'):
                module.load_credentials()


class BootstrapTest(unittest.TestCase):
    def test_failed_install_retries_and_concurrent_calls_share_the_result(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            venv = root / 'openreview-venv'
            python = venv / ('Scripts/python.exe' if module.os.name == 'nt' else 'bin/python')
            ready = root / 'ready'
            installations = []

            def run(args, **kwargs):
                if 'venv' in args:
                    python.parent.mkdir(parents=True, exist_ok=True)
                    python.touch()
                elif 'pip' in args:
                    installations.append(args)
                    if len(installations) == 1:
                        raise subprocess.CalledProcessError(1, args)
                    time.sleep(0.1)
                    ready.touch()
                elif '-c' in args:
                    return subprocess.CompletedProcess(args, 0 if ready.exists() else 1)
                else:
                    self.assertEqual(args[:2], [str(python), '-I'])
                return subprocess.CompletedProcess(args, 0)

            def bootstrap():
                with self.assertRaises(SystemExit) as result:
                    module.ensure_client()
                self.assertEqual(result.exception.code, 0)

            with patch.object(module, 'CONF_DIR', root), patch.object(module, 'VENV_DIR', venv), \
                    patch.dict(module.sys.modules, {'openreview': None}), patch.object(module.subprocess, 'run', side_effect=run):
                with self.assertRaisesRegex(RuntimeError, '自动安装失败'):
                    module.ensure_client()
                with ThreadPoolExecutor(max_workers=2) as pool:
                    for result in [pool.submit(bootstrap), pool.submit(bootstrap)]:
                        result.result()
                bootstrap()
            self.assertEqual(len(installations), 2)


if __name__ == '__main__':
    unittest.main()
