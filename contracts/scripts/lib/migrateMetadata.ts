import { ethers } from "hardhat";

/**
 * Moves every SkyBud's metadata from the metadata contract currently used by
 * SkyBuds to a freshly deployed SkyBudsMetadata, then points SkyBuds at it.
 *
 * Order matters: the new contract is owned by the signer while data is copied
 * and checked; ownership goes to SkyBuds and SkyBuds is switched over only once
 * every token matches. If anything fails before the switch, SkyBuds still uses
 * the old contract and nothing is lost.
 *
 * Runs as the first configured account (MNEMONIC index 0), which must own SkyBuds.
 */
export async function migrateMetadata(
	skyBudsAddress: string,
	log: (...args: unknown[]) => void = console.log
) {
	const [signer] = await ethers.getSigners();
	const skyBuds = await ethers.getContractAt("SkyBuds", skyBudsAddress);

	const skyBudsOwner = await skyBuds.owner();
	if (skyBudsOwner.toLowerCase() !== signer.address.toLowerCase()) {
		throw new Error(`Signer ${signer.address} is not the SkyBuds owner (${skyBudsOwner})`);
	}

	const oldMetadataAddress = await skyBuds.contractSkybudsMetadata();
	const oldMetadata = await ethers.getContractAt("SkyBudsMetadata", oldMetadataAddress);
	const nameStorageAddress = await oldMetadata.contractNameStorage();
	const supply = await skyBuds.totalSupply();

	log("SkyBuds:", skyBudsAddress);
	log("Old metadata contract:", oldMetadataAddress);
	log("NameStorage (reused):", nameStorageAddress);
	log("Tokens to copy:", supply.toString());

	// Read and validate everything before spending gas on the deploy.
	const tokens = [];
	for (let tokenId = 1n; tokenId <= supply; tokenId++) {
		if (!(await oldMetadata.tokenDataExists(tokenId))) {
			throw new Error(`Token ${tokenId} has no data in the old metadata contract; aborting before deploy`);
		}
		const m = await oldMetadata.getMetadata(tokenId);
		tokens.push({
			tokenId,
			encoded: m.encodedMetadata,
			base64Uri: m.base64Uri,
			// decode returns all 10 slots; empty slots are 0 and encode rejects 0
			// (copied into a plain array: ethers Results are read-only and can't be passed back as args)
			wearables: Array.from(m.wearableIds as bigint[]).filter((id) => id > 0n),
			isTalkative: m.isTalkative_,
			speed: m.speed,
			laziness: m.laziness,
			color: m.color,
			tokenURI: await oldMetadata.generateTokenURI(tokenId),
		});
	}

	const factory = await ethers.getContractFactory("SkyBudsMetadata");
	const newMetadata = await factory.deploy(nameStorageAddress);
	await newMetadata.waitForDeployment();
	const newMetadataAddress = await newMetadata.getAddress();
	log("New metadata contract deployed at:", newMetadataAddress);

	for (const t of tokens) {
		const tx = await newMetadata.setMetadata(
			t.tokenId,
			t.wearables,
			t.isTalkative,
			t.speed,
			t.laziness,
			t.color,
			t.base64Uri
		);
		await tx.wait();

		const copiedEncoded = await newMetadata.getEncodedMetadata(t.tokenId);
		const copiedUri = await newMetadata.getBase64Uri(t.tokenId);
		if (copiedEncoded !== t.encoded || copiedUri !== t.base64Uri) {
			throw new Error(`Token ${t.tokenId} did not copy exactly; SkyBuds still uses the old contract`);
		}
		const newTokenURI = await newMetadata.generateTokenURI(t.tokenId);
		if (newTokenURI !== t.tokenURI) {
			throw new Error(
				`Token ${t.tokenId}: tokenURI from the new contract differs from the old one ` +
					`(the deployed source may differ from this repo); SkyBuds still uses the old contract`
			);
		}
		log(`Copied token ${t.tokenId}`);
	}

	await (await newMetadata.transferOwnership(skyBudsAddress)).wait();
	log("New metadata contract ownership transferred to SkyBuds");

	await (await skyBuds.setMetadataContractAddress(newMetadataAddress)).wait();
	log("SkyBuds now points at", newMetadataAddress);

	return { oldMetadataAddress, newMetadataAddress };
}
