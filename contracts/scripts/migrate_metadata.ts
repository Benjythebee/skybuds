import { migrateMetadata } from "./lib/migrateMetadata";

/**
 * Replaces the SkyBuds metadata contract with a fixed one and copies all tokens over.
 *
 * Needs in contracts/.env:
 *   MNEMONIC          - wallet that owns the SkyBuds contract
 *   SKYBUDS_ADDRESS   - the deployed SkyBuds contract
 *
 *   npm run migrate-metadata:sepolia
 *   npm run migrate-metadata:mainnet
 *
 * Afterwards set VITE_DEPLOYED_METADATA_MAINNET / _SEPOLIA in the root .env to the new address.
 */
async function main() {
	const skyBudsAddress = process.env.SKYBUDS_ADDRESS;
	if (!skyBudsAddress) {
		throw new Error("Set SKYBUDS_ADDRESS in contracts/.env");
	}
	await migrateMetadata(skyBudsAddress);
}

main()
	.then(() => process.exit(0))
	.catch((error) => {
		console.error(error);
		process.exit(1);
	});
