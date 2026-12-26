// the quick look inside a mod file, shared by mod-update.mjs and mod-transfer.mjs

// names a Block Story mod has no business using. .NET keeps every type and method a DLL calls as a
// plain zero-ended word inside the file, so an exact-word match finds them without decompiling.
// it won't stop someone determined to hide things, it's there to catch the obvious, and the author
// already passed a full check by hand on their first mod.
// trusted authors only get held for the first two, the rest is normal for some mods (update checks,
// settings in the registry) and they've earned the benefit of the doubt
const alwaysHold = new Set(["starts other programs", "loads hidden code"]);
const watched = {
  "goes on the internet": ["WebClient", "HttpClient", "HttpWebRequest", "WebRequest", "UnityWebRequest", "Socket", "TcpClient", "UdpClient", "TcpListener", "Dns", "Ping", "SmtpClient"],
  "starts other programs": ["Process", "ProcessStartInfo"],
  "loads hidden code": ["LoadFrom", "LoadFile", "UnsafeLoadFrom", "CompileAssemblyFromSource", "DllImportAttribute"],
  "reads the registry": ["Registry", "RegistryKey"],
};

export function scan(bytes) {
  const words = new Set(bytes.toString("latin1").split("\0"));
  const found = [];
  for (const [what, names] of Object.entries(watched)) {
    const hits = names.filter(n => words.has(n));
    if (hits.length) found.push({ text: `${what} (${hits.join(", ")})`, serious: alwaysHold.has(what) });
  }
  // deleting a file is fine on its own (configs), deleting whole folders isn't
  if (words.has("Directory") && words.has("Delete")) found.push({ text: "can delete folders (Directory.Delete)", serious: false });
  return found;
}
