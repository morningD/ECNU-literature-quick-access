#!/usr/bin/env python3
"""Offline regression tests for the OpenReview batch command."""
import importlib.util
import io
import json
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location('openreview_api', Path(__file__).with_name('openreview-api.py'))
api = importlib.util.module_from_spec(spec)
spec.loader.exec_module(api)

VALID = b'%PDF-1.4\nvalid test PDF'


class BatchTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.output = self.root / 'pdfs'
        self.input = self.root / 'urls.txt'
        self.input.write_text('https://openreview.net/forum?id=first\n'
                              'https://openreview.net/pdf?id=first\n'
                              'https://openreview.net/forum?id=second\n'
                              'https://openreview.net/forum?id=third\n')
        self.session = Mock()
        self.session.__enter__ = Mock(return_value=self.session)
        self.session.__exit__ = Mock(return_value=False)
        client = SimpleNamespace(session=self.session, headers={'Authorization': 'Bearer test'})
        self.login = Mock(return_value=client)
        self.sleep = Mock()
        self.stderr = io.StringIO()
        self.stdout = io.StringIO()
        for override in (
            patch.object(api, 'load_credentials', return_value={'username': 'test', 'password': 'test'}),
            patch.object(api, 'ensure_client', return_value=SimpleNamespace(
                api=SimpleNamespace(OpenReviewClient=self.login))),
            patch.object(api.shutil, 'which', return_value='/test/pdftotext'),
            patch.object(api.time, 'monotonic', return_value=100.0),
            patch.object(api.time, 'sleep', self.sleep),
            patch.object(api.subprocess, 'run', side_effect=self.verify),
            redirect_stdout(self.stdout), redirect_stderr(self.stderr),
        ):
            self.enterContext(override)

    def verify(self, args, **kwargs):
        self.assertEqual(args[0], '/test/pdftotext')
        code = 0 if Path(args[1]).read_bytes() == VALID else 1
        return subprocess.CompletedProcess(args, code)

    def respond(self, *responses):
        contexts = []
        for status, data, headers in responses:
            response = Mock(status_code=status, content=data, headers=headers)
            response.__enter__ = Mock(return_value=response)
            response.__exit__ = Mock(return_value=False)
            contexts.append(response)
        self.session.get.side_effect = contexts

    def progress(self):
        return json.loads((self.output / 'openreview-progress.json').read_text())

    def test_one_login_rate_limit_and_resume(self):
        self.respond((200, VALID, {}), (429, b'', {'Retry-After': '25'}))
        self.assertEqual(api.batch_download(self.input, self.output), 2)
        self.login.assert_called_once_with(baseurl=api.OPENREVIEW_V2, username='test', password='test')
        self.assertEqual([r.kwargs['params']['id'] for r in self.session.get.call_args_list],
                         ['first', 'second'])
        self.sleep.assert_called_once_with(2.5)
        self.assertEqual(self.progress()['rate_limit'], {'id': 'second', 'retry_after': '25'})
        self.assertEqual([p['status'] for p in self.progress()['items']],
                         ['downloaded', 'rate_limited', 'pending'])
        self.assertEqual((self.output / 'openreview-first.pdf').read_bytes(), VALID)

        self.login.reset_mock()
        self.session.get.reset_mock()
        self.respond((404, b'', {}), (200, VALID, {}), (200, VALID, {}))
        self.assertEqual(api.batch_download(self.input, self.output), 0)
        self.login.assert_called_once()
        self.assertEqual([(r.args[0], r.kwargs['params']['id']) for r in self.session.get.call_args_list], [
            (f'{api.OPENREVIEW_V2}/pdf', 'second'),
            (f'{api.OPENREVIEW_V1}/pdf', 'second'),
            (f'{api.OPENREVIEW_V2}/pdf', 'third'),
        ])
        self.assertEqual([p['status'] for p in self.progress()['items']], ['cached', 'downloaded', 'downloaded'])
        self.assertEqual(api.batch_download(self.input, self.output), 0)
        self.assertEqual(self.login.call_count, 1)

    def test_bad_pdf_never_reaches_output(self):
        self.respond((200, b'%PDF-1.4\ninvalid', {}), (200, VALID, {}), (403, b'', {}))
        self.assertEqual(api.batch_download(self.input, self.output), 2)
        self.assertEqual(sorted(p.name for p in self.output.glob('*.pdf')), ['openreview-second.pdf'])
        self.assertEqual(list(self.output.glob('*.tmp')), [])
        self.assertEqual([p['status'] for p in self.progress()['items']], ['failed', 'downloaded', 'failed'])

    def test_invalid_list_fails_before_login(self):
        self.input.write_text('https://example.invalid/forum?id=first\n')
        with self.assertRaisesRegex(ValueError, 'line 1'):
            api.batch_download(self.input, self.output)
        self.login.assert_not_called()
        self.assertFalse(self.output.exists())

    def test_login_rate_limit_saves_pending_state(self):
        self.login.side_effect = RuntimeError({'status': 429})
        self.assertEqual(api.batch_download(self.input, self.output), 2)
        self.session.get.assert_not_called()
        self.assertEqual(self.progress()['rate_limit'], {'phase': 'login'})
        self.assertTrue(all(item['status'] == 'pending' for item in self.progress()['items']))


if __name__ == '__main__':
    unittest.main()
