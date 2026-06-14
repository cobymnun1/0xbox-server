// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface ITokenMessenger {
    /// CCTP V1 depositForBurn (Noble only supports V1).
    function depositForBurn(
        uint256 amount,
        uint32 destinationDomain,
        bytes32 mintRecipient,
        address burnToken
    ) external returns (uint64 nonce);
}
