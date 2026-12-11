require('dotenv').config();
import { HardhatUserConfig } from "hardhat/config";
import "@nomicfoundation/hardhat-toolbox";

// Alchemy key comes from contracts/.env (ALCHEMY_KEY); never hardcode it here.
// Without a key, fall back to Base's public RPC (rate-limited, fine for reads and tests).
const rpcUrl = (alchemyNetwork: string, publicUrl: string) =>
  process.env.ALCHEMY_KEY
    ? `https://${alchemyNetwork}.g.alchemy.com/v2/${process.env.ALCHEMY_KEY}`
    : publicUrl;

// Deployer wallet from contracts/.env (MNEMONIC). Left empty, the networks still
// work for read-only scripts; anything that sends a transaction will fail.
const accounts = process.env.MNEMONIC
  ? { mnemonic: process.env.MNEMONIC, path: "m/44'/60'/0'/0", initialIndex: 0, count: 20, passphrase: "" }
  : [];

const config: HardhatUserConfig = {
    defaultNetwork: "sepolia",
    etherscan:{
      apiKey: process.env.ETHERSCAN_API_KEY,
    },
    sourcify: {
      enabled: true
    },
    networks: {
      hardhat: {
      },
      sepolia: {
        chainId: 84532,
        url: rpcUrl("base-sepolia", "https://sepolia.base.org"),
        accounts,
      },
      mainnet: {
        chainId:8453,
        url: rpcUrl("base-mainnet", "https://mainnet.base.org"),
        accounts,
      
      }
    },
    solidity: {
      version: "0.8.28",
      settings: {
        optimizer: {
          enabled: true,
          runs: 100
        },
        viaIR: true,
      }
    },
    paths: {
      sources: "./contracts",
      tests: "./test",
      cache: "./cache",
      artifacts: "./artifacts"
    },
    mocha: {
      timeout: 40000
    },
    typechain: {
      outDir: "typechain-types",
      target: "ethers-v6",
    }
  }
export default config;