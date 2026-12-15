def pytest_configure(config):
    config.addinivalue_line("markers", "integration: requires live configured providers")
