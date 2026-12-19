from unittest.mock import patch

import pytest

from textgenhub.webui import chatgpt
from textgenhub.core.provider import SimpleProvider, _chatgpt_failure


def test_ask_forwards_selection():
    with patch('textgenhub.webui.chatgpt.chatgpt.SimpleProvider') as provider:
        provider.return_value.ask.return_value = 'answer'
        assert chatgpt.ask('hello', model='GPT-6 Luna', effort='High', selection_failure='warn') == 'answer'
        kwargs = provider.return_value.ask.call_args.kwargs
        assert (kwargs['model'], kwargs['effort'], kwargs['selection_failure']) == ('GPT-6 Luna', 'High', 'warn')


def test_invalid_selection_rejected_before_launch():
    provider = SimpleProvider('chatgpt', 'chatgpt_cli.js', __import__('pathlib').Path('.'))
    with pytest.raises(ValueError):
        provider.ask('hello', model='', selection_failure='warn')
    with pytest.raises(ValueError):
        provider.ask('hello', effort='High', selection_failure='ignore')


def test_selection_failure_is_identifiable():
    error = _chatgpt_failure('{"event":"error","stage":"selection","failure_class":"request_rejected",'
                            '"selection_reason":"model_unavailable"}', 1)
    assert error.stage == 'selection'
    assert error.failure_class == 'request_rejected'
    assert 'model_unavailable' in str(error)
