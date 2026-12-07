import pefile, os, sys
sp = r"C:\Users\Administrator\AppData\Local\Doubao\User Data\sandbox_runtime\bases\fa694f517e5995233c80a9a8db5212c2\python\Lib\site-packages"
target = os.path.join(sp, "onnxruntime", "capi", "onnxruntime_providers_cuda.dll")
dlls = []
def imports(path, depth=0):
    try:
        pe = pefile.PE(path, fast_load=True)
        pe.parse_data_directories(directories=[pefile.DIRECTORY_ENTRY['IMAGE_DIRECTORY_ENTRY_IMPORT']])
        names = set()
        for entry in getattr(pe, 'DIRECTORY_ENTRY_IMPORT', []):
            n = entry.dll.decode('ascii', 'ignore').lower()
            if n.endswith('.dll'):
                names.add(n)
        return names
    except Exception as e:
        return set()
for f in [target]:
    print("=", os.path.basename(f))
    for n in sorted(imports(f)):
        print("  ", n)
