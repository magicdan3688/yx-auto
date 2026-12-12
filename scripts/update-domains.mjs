#!/usr/bin/env node
import dns from 'node:dns/promises';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';

// 候选优选域名池（优先三网分运营商，再补充稳定三网通用域名）
const CANDIDATE_DOMAINS = [
  { name: '电信优选域名', domain: 'ct.090227.xyz' },
  { name: '联通优选域名', domain: 'cu.090227.xyz' },
  { name: '移动优选域名', domain: 'cmcc.090227.xyz' },
  { name: '三网优选-090227', domain: 'cf.090227.xyz' },
  { name: '三网优选-877774', domain: 'cf.877774.xyz' },
  { name: '三网优选-877771', domain: 'cf.877771.xyz' },
  { name: '三网优选-182682', domain: 'cloudflare.182682.xyz' },
  { name: '三网优选-0sm', domain: 'cf.0sm.com' },
  { name: '三网优选-1323123', domain: 'cfip.1323123.xyz' },
  { name: '三网优选-mofashi', domain: 'cloudflare-ip.mofashi.ltd' },
  { name: '三网优选-visa', domain: 'visa.cn' },
  { name: '三网优选-icook', domain: 'icook.hk' },
];

// Cloudflare 官方 IPv4 网段（用于过滤过期停放域名，如阿里云 47.x.x.x）
const CF_IPV4_CIDRS = [
  '173.245.48.0/20',
  '103.21.244.0/22',
  '103.22.200.0/22',
  '103.31.4.0/22',
  '141.101.64.0/18',
  '108.162.192.0/18',
  '190.93.240.0/20',
  '188.114.96.0/20',
  '197.234.240.0/22',
  '198.41.128.0/17',
  '162.158.0.0/15',
  '104.16.0.0/13',
  '104.24.0.0/14',
  '172.64.0.0/13',
  '131.0.72.0/22',
];

function ipToInt(ip) {
  return ip.split('.').reduce((acc, oct) => ((acc << 8) + Number(oct)) >>> 0, 0);
}

const parsedCidrs = CF_IPV4_CIDRS.map((cidr) => {
  const [base, bits] = cidr.split('/');
  const mask = bits === '0' ? 0 : (~0 << (32 - Number(bits))) >>> 0;
  return { net: ipToInt(base) & mask, mask };
});

function isCloudflareIP(ip) {
  if (!net.isIPv4(ip)) return false;
  const n = ipToInt(ip);
  return parsedCidrs.some(({ net: base, mask }) => (n & mask) === base);
}

function checkTcp443(ip, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: ip, port: 443 });
    const done = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

async function checkDomain(item) {
  try {
    const ips = await dns.resolve4(item.domain);
    const cfIps = ips.filter(isCloudflareIP);
    if (cfIps.length === 0) {
      console.log(`[SKIP - 非CF IP] ${item.domain} -> ${ips.join(', ')}`);
      return false;
    }
    const reachable = await checkTcp443(cfIps[0]);
    if (!reachable) {
      console.log(`[SKIP - 443不可达] ${item.domain} (${cfIps[0]})`);
      return false;
    }
    console.log(`[OK] ${item.name} (${item.domain}) -> ${cfIps[0]}`);
    return true;
  } catch (err) {
    console.log(`[SKIP - 解析失败] ${item.domain}: ${err.code || err.message}`);
    return false;
  }
}

async function main() {
  const alive = [];
  for (const item of CANDIDATE_DOMAINS) {
    if (await checkDomain(item)) {
      alive.push(item);
    }
  }

  // 安全阈值：防止临时网络波动误清空优选列表
  if (alive.length < 3) {
    console.error(`存活域名仅 ${alive.length} 个（低于安全阈值 3），放弃本次更新。`);
    process.exit(1);
  }

  const workerPath = path.resolve(process.cwd(), '_worker.js');
  const content = fs.readFileSync(workerPath, 'utf8');

  const listLines = alive
    .map((item) => `    { name: ${JSON.stringify(item.name)}, domain: ${JSON.stringify(item.domain)} }`)
    .join(',\n');
  const replacement = `const directDomains = [\n${listLines}\n];`;

  const pattern = /const directDomains = \[[\s\S]*?\];/;
  if (!pattern.test(content)) {
    console.error('未在 _worker.js 中找到 directDomains 定义。');
    process.exit(1);
  }

  const updated = content.replace(pattern, replacement);
  if (updated === content) {
    console.log('directDomains 无变化，无需提交。');
    return;
  }

  fs.writeFileSync(workerPath, updated, 'utf8');
  console.log(`已更新 _worker.js，共写入 ${alive.length} 个存活优选域名。`);
}

main();
