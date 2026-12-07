import ctypes
import os
import subprocess
import time
import tkinter as tk

EXE = r"C:\Users\Administrator\Doubao\chats\2026-12-01\new-chat-1\MRBeat\.phira-ref\phira-main\target\release\phira-main.exe"
CWD = os.path.dirname(EXE)
CHART = r"C:\Users\Administrator\Doubao\chats\2026-12-01\new-chat-1\MRBeat\.phira-ref\phira-main\target\release\data\charts\custom\whiplash"

root = tk.Tk()
root.title("NING Beat Shell (test)")
root.geometry("1280x720+80+60")
root.configure(bg="#0b0e16")

tk.Label(root, text="NING BEAT  ·  SHELL", bg="#0b0e16", fg="#5ec8ff",
         font=("Segoe UI", 10)).place(x=12, y=8)
tk.Label(root, text="Phira 判定内核嵌入区 ↓", bg="#0b0e16", fg="#6f7d95",
         font=("Segoe UI", 8)).place(x=12, y=682)

root.update_idletasks()
root.update()

hwnd = root.winfo_id()
parent = ctypes.windll.user32.GetParent(hwnd) or hwnd
print("tk hwnd", hwnd, "parent", parent, flush=True)

env = os.environ.copy()
env["NINGBEAT_PARENT_HWND"] = str(parent)
env["NINGBEAT_EMBED_RECT"] = "40,30,1200,675"
env["NINGBEAT_CHART"] = CHART
env["NINGBEAT_WINDOW_TITLE"] = "NING Beat Game"

proc = subprocess.Popen([EXE], cwd=CWD, env=env)
print("phira pid", proc.pid, flush=True)

root.mainloop()
