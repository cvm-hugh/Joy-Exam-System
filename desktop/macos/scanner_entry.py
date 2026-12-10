"""Frozen Streamlit service. Runs only the scan page bundled in this executable."""
from pathlib import Path
import sys
from streamlit.web import cli

if __name__ == '__main__':
    root = Path(sys._MEIPASS)
    sys.argv = ['streamlit', 'run', str(root / 'app' / 'scan_ui.py'),
        '--server.address', '127.0.0.1', '--server.port', '8510',
        '--server.headless', 'true', '--browser.gatherUsageStats', 'false']
    cli.main()
