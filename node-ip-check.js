// 节点家宽/原生 IP 检测: 逐个节点查出口 IP 类型, 分类后通知
let _arg = $argument;
try { if (typeof _arg === "string") _arg = JSON.parse(_arg); } catch (e) {}
const group = (_arg && _arg.group) || "全球手动策略";
const API = "http://ip-api.com/json/?fields=status,country,countryCode,city,isp,org,as,mobile,proxy,hosting,query";
const FLAG_CC = {"🇭🇰":"HK","🇯🇵":"JP","🇺🇸":"US","🇸🇬":"SG","🇹🇼":"TW","🇰🇷":"KR","🇬🇧":"GB","🇩🇪":"DE","🇫🇷":"FR","🇳🇱":"NL","🇨🇦":"CA","🇦🇺":"AU","🇮🇩":"ID","🇻🇳":"VN","🇹🇭":"TH","🇵🇭":"PH","🇲🇾":"MY","🇮🇳":"IN","🇧🇷":"BR","🇷🇺":"RU","🇨🇳":"CN"};

const KNOWN_HOSTING_ASN = ["AS153371", "AS2914"]; // Back Waves: ping0/ip.net.coffee 判 IDC 机房, ip-api 漏判
function classify(node, d) {
  if (!d || d.status !== "success") return {node, tag:"❓ 查询失败"};
  let tag, score;
  const L = d.layer3 || {};
  const risk = (L.risk && typeof L.risk.score === "number") ? L.risk.score : null;
  if (d.proxy || (L.flags && (L.flags.proxy || L.flags.anonymizer)) || (risk !== null && risk > 50)) { tag = "⚠️ 已标记代理/高风险"; score = -1; }
  else if (L.type === "residential") { tag = "🏠 真家宽(Layer3)"; score = 4; }
  else if (d.mobile) { tag = "📱 移动网络"; score = 3; }
  else if (L.type === "business" || (L.network && L.network.type === "access" && !d.hosting)) { tag = "🏠 疑似家宽/商宽"; score = 2; }
  else if (d.hosting || L.type === "hosting" || L.type === "isp" || (L.network && L.network.type === "transit") || KNOWN_HOSTING_ASN.some(a => (d.as||"").indexOf(a) === 0)) {
    if (risk !== null && risk < 20) { tag = "🏢 机房·纯净"; score = 1; } else { tag = "🏢 机房"; score = 0; }
  }
  else { tag = "🏠 疑似家宽/ISP"; score = 2; }
  if (risk !== null) tag += " 风险" + risk;
  let native = "";
  const KW = {"HK":"HK","Hong Kong":"HK","JP":"JP","Japan":"JP","Tokyo":"JP","Osaka":"JP","US":"US","California":"US","America":"US","TW":"TW","Taiwan":"TW","SG":"SG","Singapore":"SG","KR":"KR","Korea":"KR","UK":"GB","London":"GB","DE":"DE","Germany":"DE","FR":"FR","France":"FR","NL":"NL","Netherlands":"NL","CA":"CA","Canada":"CA","AU":"AU","Australia":"AU"};
  let expect = null;
  for (const f in FLAG_CC) if (node.indexOf(f) >= 0) { expect = FLAG_CC[f]; break; }
  if (!expect) for (const k in KW) if (node.indexOf(k) >= 0) { expect = KW[k]; break; }
  if (expect) native = expect === d.countryCode ? " · 原生✓" : " · 广播嫌疑(标" + expect + "实" + d.countryCode + ")";
  return {node, tag, score, ip:d.query, loc:d.country + " " + d.city, isp:d.isp || d.org, as:d.as, native};
}

$config.getSubPolicies(group, function(rawNodes) {
  let nodes = rawNodes;
  try { if (typeof nodes === "string") nodes = JSON.parse(nodes); } catch (e) {}
  if (nodes && !Array.isArray(nodes) && Array.isArray(nodes.nodes)) nodes = nodes.nodes;
  if (Array.isArray(nodes)) nodes = nodes.map(n => (n && typeof n === "object") ? (n.name || n.node || "") : n).filter(Boolean);
  if (_arg && Array.isArray(_arg.only)) nodes = nodes.filter(n => _arg.only.indexOf(n) >= 0);
  if (!nodes || !nodes.length) {
    $notification.post("节点 IP 检测", "策略组为空或不存在", group);
    $done(); return;
  }
  const results = [];
  const cache = {};
  let idx = 0, running = 0;
  const CONC = (_arg && _arg.conc) || 12;
  function next() {
    if (idx >= nodes.length && running === 0) return finish();
    while (running < CONC && idx < nodes.length) {
      const node = nodes[idx++];
      if (node === "DIRECT" || node === "REJECT" || node.indexOf("订阅更新") === 0 || node.indexOf("住宅链") >= 0) continue;
      running++;
      $httpClient.get({url: API, node: node, timeout: (_arg && _arg.nodeTimeout) || 6000}, function(err, resp, data) {
        let d = null;
        try { d = JSON.parse(data); } catch (e) {}
        if (err || !d || d.status !== "success") { running--; results.push({node, tag:"❌ 连不上/超时", score:-1}); next(); return; }
        if (cache[d.query]) { running--; const c = Object.assign({}, cache[d.query]); c.node = node; results.push(c); next(); return; }
        // 二次核对: Layer3 Open API (免费无 key) 类型/风险/代理标记
        $httpClient.get({url: "https://api.layer3intel.com/open/" + d.query, timeout: 8000}, function(e2, r2, data2) {
          try { d.layer3 = JSON.parse(data2); } catch (e) {}
          // 三次核对: ipwho.is connection.type 抓 ip-api 漏判 hosting
          $httpClient.get({url: "https://ipwho.is/" + d.query, timeout: 6000}, function(e3, r3, data3) {
            running--;
            try { const w = JSON.parse(data3); if (w && w.connection && w.connection.type === "hosting") d.hosting = true; } catch (e) {}
            const r = classify(node, d); cache[d.query] = r; results.push(r);
            next();
          });
        });
      });
    }
  }
  function finish() {
    results.sort((a,b) => (b.score||0) - (a.score||0));
    const lines = results.map(r => r.tag + " " + r.node + (r.ip ? "\n  " + r.ip + " " + r.loc + " " + r.isp + (r.native||"") : ""));
    const home = results.filter(r => r.score >= 2).length;
    $persistentStore.write(JSON.stringify(results), "node-ip-check-last");
    console.log(lines.join("\n"));
    $notification.post("节点 IP 检测完成", group + " 共" + results.length + "个, 疑似家宽/移动 " + home + "个",
      lines.slice(0, 15).join("\n") + (lines.length > 15 ? "\n…完整结果见脚本日志" : ""));
    $done({results: results});
  }
  next();
});
