// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {Deploy} from "../script/Deploy.s.sol";

/// Only refusals are tested here: a full run() writes the deployment record and the fixture.
contract DeployChainGuardTest is Test {
    function testRefusesEveryChainThatIsNotOnTheTestList() public {
        Deploy script = new Deploy();
        uint256[4] memory chains = [uint256(1), 8453, 42161, 999_999_999];
        for (uint256 i = 0; i < chains.length; i++) {
            vm.chainId(chains[i]);
            vm.expectRevert(abi.encodeWithSelector(Deploy.ChainNotAllowed.selector, chains[i]));
            script.run();
        }
    }
}
